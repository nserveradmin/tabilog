// TabiLog サーバー v2.20
// Go + SQLite 単一バイナリ。アカウント認証（JWT/bcrypt）、旅行の保存と共有（役割ベース権限）を提供する。
// フロントエンドは ./web から静的配信し、/api/* を API として処理する（1プロセス構成）。
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math"
	"net"
	"net/http"
	"net/smtp"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "github.com/mattn/go-sqlite3"
	"golang.org/x/crypto/bcrypt"
)

const maxBodyBytes = 12 << 20 // 12MB

type Server struct {
	db             *sql.DB
	jwtKey         []byte
	publicBase     string
	loginLimiter   *rateLimiter
	regLimiter     *rateLimiter
	forgotLimiter  *rateLimiter
	smtpHost       string
	smtpPort       int
	smtpUser       string
	smtpPass       string
	smtpFrom       string
	googleID       string
	googleSecret   string
	googleRedirect string
	mapsKey        string
	aviationKey    string
	rapidKey       string
	navitimeBase   string
	yahooAppID     string
	yahooBase      string
	groqKey        string
	groqBase       string
	proxyLimiter   *rateLimiter
	upstream       *http.Client
	adminEmails    map[string]bool
}

type ctxKey string

const userIDKey ctxKey = "userID"

/* ---------- ユーティリティ ---------- */

func randomID(prefix string) string {
	b := make([]byte, 18)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return prefix + base64.RawURLEncoding.EncodeToString(b)
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]interface{}{"error": msg})
}

func readJSON(r *http.Request, v interface{}) error {
	r.Body = http.MaxBytesReader(nil, r.Body, maxBodyBytes)
	dec := json.NewDecoder(r.Body)
	return dec.Decode(v)
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		ip := strings.TrimSpace(strings.Split(xff, ",")[0])
		if ip != "" {
			return ip
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}
	return r.RemoteAddr
}

func truncRunes(s string, n int) string {
	r := []rune(s)
	if len(r) > n {
		return string(r[:n])
	}
	return s
}

/* ---------- レート制限（IP単位・スライディングウィンドウ） ---------- */

type rateLimiter struct {
	mu   sync.Mutex
	hits map[string][]time.Time
}

func newRateLimiter() *rateLimiter { return &rateLimiter{hits: map[string][]time.Time{}} }

func (rl *rateLimiter) allow(key string, limit int, window time.Duration) bool {
	now := time.Now()
	cutoff := now.Add(-window)
	rl.mu.Lock()
	defer rl.mu.Unlock()
	arr := rl.hits[key]
	kept := arr[:0]
	for _, t := range arr {
		if t.After(cutoff) {
			kept = append(kept, t)
		}
	}
	if len(kept) >= limit {
		rl.hits[key] = kept
		return false
	}
	rl.hits[key] = append(kept, now)
	return true
}

/* ---------- JWT（HS256・自前実装） ---------- */

func (s *Server) issueToken(userID string) string {
	now := time.Now()
	header := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"HS256","typ":"JWT"}`))
	payloadBytes, _ := json.Marshal(map[string]interface{}{
		"sub": userID,
		"iat": now.Unix(),
		"exp": now.Add(30 * 24 * time.Hour).Unix(),
	})
	payload := base64.RawURLEncoding.EncodeToString(payloadBytes)
	msg := header + "." + payload
	mac := hmac.New(sha256.New, s.jwtKey)
	mac.Write([]byte(msg))
	return msg + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (s *Server) verifyToken(tok string) (string, error) {
	parts := strings.Split(tok, ".")
	if len(parts) != 3 {
		return "", errors.New("bad token")
	}
	mac := hmac.New(sha256.New, s.jwtKey)
	mac.Write([]byte(parts[0] + "." + parts[1]))
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil || subtle.ConstantTimeCompare(sig, mac.Sum(nil)) != 1 {
		return "", errors.New("bad signature")
	}
	pb, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", err
	}
	var claims struct {
		Sub string `json:"sub"`
		Exp int64  `json:"exp"`
	}
	if err := json.Unmarshal(pb, &claims); err != nil {
		return "", err
	}
	if claims.Sub == "" || time.Now().Unix() > claims.Exp {
		return "", errors.New("expired")
	}
	return claims.Sub, nil
}

func (s *Server) auth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		h := r.Header.Get("Authorization")
		if !strings.HasPrefix(h, "Bearer ") {
			writeErr(w, http.StatusUnauthorized, "ログインが必要です")
			return
		}
		uid, err := s.verifyToken(strings.TrimSpace(h[len("Bearer "):]))
		if err != nil {
			writeErr(w, http.StatusUnauthorized, "ログインが必要です")
			return
		}
		/* 停止中のユーザーはトークンが有効でも API を使えない */
		var suspended int
		if err := s.db.QueryRow(`SELECT suspended FROM users WHERE id=?`, uid).Scan(&suspended); err == nil && suspended != 0 {
			writeErr(w, http.StatusForbidden, "アカウントが停止されています")
			return
		}
		/* v2.20：最終アクセスを記録する（オンライン表示用）。書き込み頻度を抑えるため、
		   前回更新から60秒以上空いている場合だけ現在時刻に更新する */
		now := time.Now().Unix()
		_, _ = s.db.Exec(`UPDATE users SET last_seen_at=? WHERE id=? AND last_seen_at<=?`, now, uid, now-60)
		ctx := context.WithValue(r.Context(), userIDKey, uid)
		next(w, r.WithContext(ctx))
	}
}

func userID(r *http.Request) string {
	v, _ := r.Context().Value(userIDKey).(string)
	return v
}

/* ---------- 管理者判定（env ADMIN_EMAILS、カンマ区切り・大文字小文字を区別しない） ---------- */

func (s *Server) isAdminEmail(email string) bool {
	return s.adminEmails[strings.ToLower(strings.TrimSpace(email))]
}

// admin は管理者専用ハンドラの前段チェック。メールアドレスは DB の登録値で判定する。
func (s *Server) admin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var email string
		if err := s.db.QueryRow(`SELECT email FROM users WHERE id=?`, userID(r)).Scan(&email); err != nil || !s.isAdminEmail(email) {
			writeErr(w, http.StatusForbidden, "管理者のみ利用できます")
			return
		}
		next(w, r)
	}
}

/* ---------- 署名付き state（OAuth 用、HMAC + 10分有効） ---------- */

func (s *Server) signState(payload string) string {
	exp := time.Now().Add(10 * time.Minute).Unix()
	body := payload + "|" + strconv.FormatInt(exp, 10)
	mac := hmac.New(sha256.New, s.jwtKey)
	mac.Write([]byte(body))
	return base64.RawURLEncoding.EncodeToString([]byte(body)) + "." + base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

func (s *Server) verifyState(state string) (string, bool) {
	parts := strings.Split(state, ".")
	if len(parts) != 2 {
		return "", false
	}
	body, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", false
	}
	mac := hmac.New(sha256.New, s.jwtKey)
	mac.Write(body)
	if subtle.ConstantTimeCompare(sig, mac.Sum(nil)) != 1 {
		return "", false
	}
	idx := strings.LastIndex(string(body), "|")
	if idx < 0 {
		return "", false
	}
	exp, err := strconv.ParseInt(string(body)[idx+1:], 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return "", false
	}
	return string(body)[:idx], true
}

/* ---------- 認証API ---------- */

type userOut struct {
	ID       string `json:"id"`
	Nickname string `json:"nickname"`
	Email    string `json:"email"`
	IsAdmin  bool   `json:"isAdmin"`
}

func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	if !s.regLimiter.allow(clientIP(r), 5, time.Minute) {
		writeErr(w, http.StatusTooManyRequests, "しばらく待ってから再度お試しください")
		return
	}
	var req struct {
		Nickname string `json:"nickname"`
		Email    string `json:"email"`
		Password string `json:"password"`
		Agree    bool   `json:"agree"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	req.Nickname = truncRunes(strings.TrimSpace(req.Nickname), 50)
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	if req.Nickname == "" {
		writeErr(w, http.StatusBadRequest, "ニックネームを入力してください")
		return
	}
	if !strings.Contains(req.Email, "@") || len(req.Email) > 254 {
		writeErr(w, http.StatusBadRequest, "メールアドレスの形式が正しくありません")
		return
	}
	if n := len([]rune(req.Password)); n < 8 || n > 200 {
		writeErr(w, http.StatusBadRequest, "パスワードは8文字以上200文字以内で入力してください")
		return
	}
	if !req.Agree {
		writeErr(w, http.StatusBadRequest, "利用規約とプライバシーポリシーへの同意が必要です")
		return
	}
	var exists int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE email=?`, req.Email).Scan(&exists); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if exists > 0 {
		writeErr(w, http.StatusConflict, "このメールアドレスは既に登録されています")
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	now := time.Now().Unix()
	u := userOut{ID: randomID("u_"), Nickname: req.Nickname, Email: req.Email, IsAdmin: s.isAdminEmail(req.Email)}
	if _, err := s.db.Exec(`INSERT INTO users(id, nickname, email, password_hash, agreed_at, created_at) VALUES(?,?,?,?,?,?)`,
		u.ID, u.Nickname, u.Email, string(hash), now, now); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]interface{}{"user": u})
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if !s.loginLimiter.allow(clientIP(r), 10, time.Minute) {
		writeErr(w, http.StatusTooManyRequests, "しばらく待ってから再度お試しください")
		return
	}
	var req struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	var u userOut
	var hash string
	var suspended int
	err := s.db.QueryRow(`SELECT id, nickname, email, password_hash, suspended FROM users WHERE email=?`, email).Scan(&u.ID, &u.Nickname, &u.Email, &hash, &suspended)
	if err != nil || bcrypt.CompareHashAndPassword([]byte(hash), []byte(req.Password)) != nil {
		writeErr(w, http.StatusUnauthorized, "メールアドレスまたはパスワードが正しくありません")
		return
	}
	if suspended != 0 {
		writeErr(w, http.StatusForbidden, "アカウントが停止されています")
		return
	}
	u.IsAdmin = s.isAdminEmail(u.Email)
	writeJSON(w, http.StatusOK, map[string]interface{}{"token": s.issueToken(u.ID), "user": u})
}

func (s *Server) handleMe(w http.ResponseWriter, r *http.Request) {
	var u userOut
	err := s.db.QueryRow(`SELECT id, nickname, email FROM users WHERE id=?`, userID(r)).Scan(&u.ID, &u.Nickname, &u.Email)
	if err != nil {
		writeErr(w, http.StatusNotFound, "ユーザーが見つかりません")
		return
	}
	u.IsAdmin = s.isAdminEmail(u.Email)
	writeJSON(w, http.StatusOK, map[string]interface{}{"user": u})
}

/* ---------- パスワード再設定（v2.17） ----------
   トークンは平文を保存せず SHA-256 ハッシュで持ち、有効期限30分・1回限り。
   発行時にそのユーザーの未使用トークンはすべて無効化する。 */

// resetURL は再設定ページの絶対 URL を組み立てる（メール本文・管理者への返却・ログ出力用）。
func (s *Server) resetURL(token string) string {
	base := strings.TrimSuffix(s.publicBase, "/")
	if base == "" {
		base = "https://nserver.taila9210d.ts.net/tabilog"
	}
	return base + "/reset?token=" + token
}

// issuePasswordReset は再設定トークンを発行し、平文トークンを返す（保存はハッシュのみ）。
func (s *Server) issuePasswordReset(userID string) (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	token := hex.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	now := time.Now().Unix()
	if _, err := s.db.Exec(`UPDATE password_resets SET used_at=? WHERE user_id=? AND used_at=0`, now, userID); err != nil {
		return "", err
	}
	if _, err := s.db.Exec(`INSERT INTO password_resets(id, user_id, token_hash, expires_at, used_at, created_at) VALUES(?,?,?,?,0,?)`,
		randomID("pr_"), userID, hex.EncodeToString(sum[:]), now+30*60, now); err != nil {
		return "", err
	}
	return token, nil
}

// deliverPasswordReset は再設定リンクを届ける。SMTP が設定されていればメール送信し、
// 未設定ならサーバーログに1行出力する（運用者が journalctl で拾って本人へ手渡しする）。
func (s *Server) deliverPasswordReset(email, nickname, token string) {
	link := s.resetURL(token)
	if s.smtpHost == "" || s.smtpFrom == "" {
		log.Printf("password reset link for %s: %s", email, link)
		return
	}
	subject := "=?UTF-8?B?" + base64.StdEncoding.EncodeToString([]byte("TabiLog パスワード再設定のご案内")) + "?="
	body := nickname + " 様\r\n\r\n" +
		"TabiLog のパスワード再設定を受け付けました。\r\n" +
		"下記のリンクを開いて、新しいパスワードを設定してください（有効期限は30分です）。\r\n\r\n" +
		link + "\r\n\r\n" +
		"この手続きに心当たりがない場合は、このメールを無視してください。\r\n"
	msg := "From: " + s.smtpFrom + "\r\n" +
		"To: " + email + "\r\n" +
		"Subject: " + subject + "\r\n" +
		"MIME-Version: 1.0\r\n" +
		"Content-Type: text/plain; charset=UTF-8\r\n\r\n" + body
	var auth smtp.Auth
	if s.smtpUser != "" {
		auth = smtp.PlainAuth("", s.smtpUser, s.smtpPass, s.smtpHost)
	}
	addr := net.JoinHostPort(s.smtpHost, strconv.Itoa(s.smtpPort))
	if err := smtp.SendMail(addr, auth, s.smtpFrom, []string{email}, []byte(msg)); err != nil {
		/* 送信に失敗してもリンクを失わないよう、ログに残す */
		log.Printf("password reset mail send failed for %s: %v (link: %s)", email, err, link)
		return
	}
	log.Printf("password reset mail sent to %s", email)
}

// handleForgotPassword はアカウントの有無にかかわらず常に汎用メッセージで 200 を返す（列挙防止）。
func (s *Server) handleForgotPassword(w http.ResponseWriter, r *http.Request) {
	if !s.forgotLimiter.allow(clientIP(r), 5, time.Minute) {
		writeErr(w, http.StatusTooManyRequests, "しばらく待ってから再度お試しください")
		return
	}
	var req struct {
		Email string `json:"email"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	var userID, nickname string
	if err := s.db.QueryRow(`SELECT id, nickname FROM users WHERE email=?`, email).Scan(&userID, &nickname); err == nil {
		if token, err := s.issuePasswordReset(userID); err == nil {
			s.deliverPasswordReset(email, nickname, token)
		} else {
			log.Printf("password reset issue failed for %s: %v", email, err)
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"message": "パスワード再設定用の案内を送信しました。メールをご確認ください。"})
}

func (s *Server) handleResetPassword(w http.ResponseWriter, r *http.Request) {
	if !s.forgotLimiter.allow("reset:"+clientIP(r), 10, time.Minute) {
		writeErr(w, http.StatusTooManyRequests, "しばらく待ってから再度お試しください")
		return
	}
	var req struct {
		Token    string `json:"token"`
		Password string `json:"password"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	if n := len([]rune(req.Password)); n < 8 || n > 200 {
		writeErr(w, http.StatusBadRequest, "パスワードは8文字以上200文字以内で入力してください")
		return
	}
	genericErr := "リンクが無効か、有効期限が切れています。お手数ですが、もう一度お手続きください"
	sum := sha256.Sum256([]byte(strings.TrimSpace(req.Token)))
	var resetID, userID string
	var expiresAt, usedAt int64
	err := s.db.QueryRow(`SELECT id, user_id, expires_at, used_at FROM password_resets WHERE token_hash=?`,
		hex.EncodeToString(sum[:])).Scan(&resetID, &userID, &expiresAt, &usedAt)
	if err != nil || usedAt != 0 || time.Now().Unix() > expiresAt {
		writeErr(w, http.StatusBadRequest, genericErr)
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if _, err := s.db.Exec(`UPDATE users SET password_hash=? WHERE id=?`, string(hash), userID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	/* 使ったトークンと、そのユーザーの他の未使用トークンをすべて無効化する */
	now := time.Now().Unix()
	if _, err := s.db.Exec(`UPDATE password_resets SET used_at=? WHERE user_id=? AND used_at=0`, now, userID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}

// handleAdminResetLink は管理者が対象ユーザーの再設定リンクを発行する（LINE 等で手渡す運用用）。
func (s *Server) handleAdminResetLink(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	var email string
	err := s.db.QueryRow(`SELECT email FROM users WHERE id=?`, targetID).Scan(&email)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "ユーザーが見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	token, err := s.issuePasswordReset(targetID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"url": s.resetURL(token), "email": email, "expiresInMinutes": 30,
	})
}

/* ---------- Google ログイン（環境変数が未設定なら無効） ---------- */

func (s *Server) googleEnabled() bool {
	return s.googleID != "" && s.googleSecret != ""
}

func (s *Server) handleConfig(w http.ResponseWriter, r *http.Request) {
	/* キー値そのものは絶対に返さず、有効かどうかだけを知らせる */
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"googleEnabled":  s.googleEnabled(),
		"mapsEnabled":    s.mapsKey != "",
		"flightsEnabled": s.aviationKey != "",
		"transitEnabled": s.rapidKey != "",
		"yahooEnabled":   s.yahooAppID != "",
		"aiEnabled":      s.groqKey != "",
	})
}

/* ---------- 外部APIプロキシ（v2.12：サーバー側キー方式） ----------
   APIキーはサーバーの env にだけ置き、ブラウザからはこのプロキシ経由でのみ呼ぶ。
   クライアントへは /api/config で有効可否だけを知らせ、キー値は渡さない。 */

// proxyGet は上流 API へ GET し、JSON 応答をそのままクライアントへ返す。
// 通信失敗・上流の非200・上流のエラーステータスは 502 に変換し、詳細はクライアントへ出さない。
func (s *Server) proxyGet(w http.ResponseWriter, upstreamURL string) {
	resp, err := s.upstream.Get(upstreamURL)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "外部サービスに接続できませんでした")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	/* Google 系は HTTP 200 でも status フィールドでエラーを返すため、ここで 502 に変換する。
	   Aviationstack のエラー（error フィールド）も同様に扱う */
	var probe struct {
		Status string          `json:"status"`
		Error  json.RawMessage `json:"error"`
	}
	if json.Unmarshal(body, &probe) == nil {
		if probe.Status != "" && probe.Status != "OK" && probe.Status != "ZERO_RESULTS" {
			writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
			return
		}
		if len(probe.Error) > 0 && string(probe.Error) != "null" {
			writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
			return
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(body)
}

// proxyPre はプロキシ共通の前処理（レート制限30回/分/IP、キー未設定なら 503）。
func (s *Server) proxyPre(w http.ResponseWriter, r *http.Request, key string) bool {
	if !s.proxyLimiter.allow(clientIP(r), 30, time.Minute) {
		writeErr(w, http.StatusTooManyRequests, "しばらく待ってから再度お試しください")
		return false
	}
	if key == "" {
		writeErr(w, http.StatusServiceUnavailable, "この機能は現在利用できません")
		return false
	}
	return true
}

func (s *Server) handleMapsPlaces(w http.ResponseWriter, r *http.Request) {
	/* v2.19：プロバイダ切替。YAHOO_APP_ID があれば Yahoo!ローカルサーチを優先し、
	   結果は Google Places と同じ形に正規化して返す（クライアントは無改造で使える）。
	   なければ従来の Google Places プロキシ（キー未設定なら 503）。 */
	if s.yahooAppID != "" {
		s.handlePlacesYahoo(w, r)
		return
	}
	if !s.proxyPre(w, r, s.mapsKey) {
		return
	}
	var req struct {
		Query string `json:"query"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	q := strings.TrimSpace(req.Query)
	if q == "" {
		writeErr(w, http.StatusBadRequest, "キーワードを入力してください")
		return
	}
	u := "https://maps.googleapis.com/maps/api/place/textsearch/json?language=ja&query=" + url.QueryEscape(q) + "&key=" + url.QueryEscape(s.mapsKey)
	s.proxyGet(w, u)
}

/* ---------- Yahoo!ローカルサーチ連携（v2.19：スポット検索、YOLP） ----------
   Google Maps のキーを使わない方針のため、「見つける」のスポット検索を
   Yahoo! Open Local Platform（YOLP）のローカルサーチ API で代替する。無料で、
   Yahoo!デベロッパーネットワークでアプリケーションを登録して発行される
   Client ID（アプリケーションID）を env YAHOO_APP_ID にだけ置く（クライアントに渡らない）。
   上限は1アプリケーションあたり50,000リクエスト/日。

   レスポンスのマッピング根拠（公式リファレンス
   https://developer.yahoo.co.jp/webapi/map/openlocalplatform/v1/localsearch.html で確認）：
   - 応答は ResultInfo（Status=200 が正常）＋ Feature 配列（0件のとき Feature は無い）
   - Feature.Name が施設名、Feature.Property.Address が1行住所
   - Feature.Geometry.Coordinates は「経度,緯度」の順のカンマ区切り文字列（世界測地系）
   - エラー時は HTTP エラーで Error オブジェクト（Code / Message）が返る
   正規化先は Google Places テキスト検索と同じ形 {status:"OK", results:[{name,
   formatted_address, geometry:{location:{lat,lng}}}]} とし、クライアント
   （discoverPlacesSearch / placeCardHtml / addPlaceToTrip 等）を無改造で使う。
   YOLP の標準応答には評価（星・件数）が含まれないため、結果に rating は付けない
   （クライアント側は「評価情報なし」表示になる）。

   クレジット表示：Yahoo!デベロッパーネットワークの API はクレジット表示が必須
   （公式「クレジット表示」ページ developer.yahoo.co.jp/attribution/）。
   クライアントは Yahoo 有効時に「見つける」画面下部へ公式スニペットを表示する。 */

const yahooDefaultBase = "https://map.yahooapis.jp"

type yolpResponse struct {
	ResultInfo struct {
		Count  int `json:"Count"`
		Total  int `json:"Total"`
		Status int `json:"Status"`
	} `json:"ResultInfo"`
	Feature []struct {
		Name     string `json:"Name"`
		Geometry struct {
			Type        string `json:"Type"`
			Coordinates string `json:"Coordinates"`
		} `json:"Geometry"`
		Property struct {
			Address string `json:"Address"`
		} `json:"Property"`
	} `json:"Feature"`
	Error *struct {
		Code    int    `json:"Code"`
		Message string `json:"Message"`
	} `json:"Error"`
}

type placeLocation struct {
	Lat float64 `json:"lat"`
	Lng float64 `json:"lng"`
}

type placeGeometry struct {
	Location placeLocation `json:"location"`
}

type placeResult struct {
	Name             string         `json:"name"`
	FormattedAddress string         `json:"formatted_address"`
	Geometry         *placeGeometry `json:"geometry,omitempty"`
}

// yolpNormalize は YOLP の生レスポンスを Google Places と同じ形に正規化する。
// エラー応答・Status 異常・パース失敗の場合は ok=false を返す。
func yolpNormalize(body []byte) (map[string]interface{}, bool) {
	var yr yolpResponse
	if err := json.Unmarshal(body, &yr); err != nil {
		return nil, false
	}
	if yr.Error != nil {
		return nil, false
	}
	if yr.ResultInfo.Status != 0 && yr.ResultInfo.Status != 200 {
		return nil, false
	}
	results := []placeResult{}
	for _, f := range yr.Feature {
		pr := placeResult{Name: f.Name, FormattedAddress: f.Property.Address}
		parts := strings.Split(f.Geometry.Coordinates, ",")
		if len(parts) == 2 {
			lng, errLng := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
			lat, errLat := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
			if errLng == nil && errLat == nil {
				pr.Geometry = &placeGeometry{Location: placeLocation{Lat: lat, Lng: lng}}
			}
		}
		results = append(results, pr)
	}
	return map[string]interface{}{"status": "OK", "results": results}, true
}

func (s *Server) handlePlacesYahoo(w http.ResponseWriter, r *http.Request) {
	if !s.proxyPre(w, r, s.yahooAppID) {
		return
	}
	var req struct {
		Query string   `json:"query"`
		Lat   *float64 `json:"lat"`
		Lng   *float64 `json:"lng"`
		Dist  *float64 `json:"dist"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	q := strings.TrimSpace(req.Query)
	if q == "" {
		writeErr(w, http.StatusBadRequest, "キーワードを入力してください")
		return
	}
	u := s.yahooBase + "/search/local/V1/localSearch?appid=" + url.QueryEscape(s.yahooAppID) +
		"&query=" + url.QueryEscape(q) + "&output=json&results=20"
	/* 任意の位置絞り込み（lat/lon は両方そろった場合のみ、dist は最大20km） */
	if req.Lat != nil && req.Lng != nil {
		if *req.Lat < -90 || *req.Lat > 90 || *req.Lng < -180 || *req.Lng > 180 {
			writeErr(w, http.StatusBadRequest, "座標が不正です")
			return
		}
		u += "&lat=" + strconv.FormatFloat(*req.Lat, 'f', 6, 64) + "&lon=" + strconv.FormatFloat(*req.Lng, 'f', 6, 64)
		if req.Dist != nil {
			if *req.Dist <= 0 || *req.Dist > 20 {
				writeErr(w, http.StatusBadRequest, "検索距離が不正です")
				return
			}
			u += "&dist=" + strconv.FormatFloat(*req.Dist, 'f', 2, 64)
		}
	}
	resp, err := s.upstream.Get(u)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "外部サービスに接続できませんでした")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	out, ok := yolpNormalize(body)
	if !ok {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleMapsDirections(w http.ResponseWriter, r *http.Request) {
	if !s.proxyPre(w, r, s.mapsKey) {
		return
	}
	var req struct {
		Origin      string `json:"origin"`
		Destination string `json:"destination"`
		Mode        string `json:"mode"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	origin := strings.TrimSpace(req.Origin)
	destination := strings.TrimSpace(req.Destination)
	if origin == "" || destination == "" {
		writeErr(w, http.StatusBadRequest, "出発地と目的地を入力してください")
		return
	}
	mode := strings.ToLower(strings.TrimSpace(req.Mode))
	if mode == "" {
		mode = "transit"
	}
	switch mode {
	case "driving", "walking", "bicycling", "transit":
	default:
		writeErr(w, http.StatusBadRequest, "移動手段が不正です")
		return
	}
	u := "https://maps.googleapis.com/maps/api/directions/json?language=ja&origin=" + url.QueryEscape(origin) +
		"&destination=" + url.QueryEscape(destination) + "&mode=" + mode + "&key=" + url.QueryEscape(s.mapsKey)
	s.proxyGet(w, u)
}

func (s *Server) handleMapsGeocode(w http.ResponseWriter, r *http.Request) {
	/* v2.21：プロバイダ切替（places と同じ優先順位）。YAHOO_APP_ID があれば
	   Yahoo!ジオコーダで場所名→座標を返し、なければ従来の Google Geocoding
	   プロキシ（生レスポンスをそのまま返す）。クライアントは NAVITIME の経路
	   検索で座標が無い予定の座標を補うために使う。 */
	if s.yahooAppID != "" {
		s.handleGeocodeYahoo(w, r)
		return
	}
	if !s.proxyPre(w, r, s.mapsKey) {
		return
	}
	var req struct {
		Address string `json:"address"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	addr := strings.TrimSpace(req.Address)
	if addr == "" {
		writeErr(w, http.StatusBadRequest, "住所を入力してください")
		return
	}
	u := "https://maps.googleapis.com/maps/api/geocode/json?language=ja&address=" + url.QueryEscape(addr) + "&key=" + url.QueryEscape(s.mapsKey)
	s.proxyGet(w, u)
}

/* ---------- Yahoo!ジオコーダ連携（v2.21：場所名→座標） ----------
   公式リファレンス（https://developer.yahoo.co.jp/webapi/map/openlocalplatform/v1/geocoder.html）
   で確認した形式：
   - GET https://map.yahooapis.jp/geocode/V1/geoCoder?appid=...&query=<住所・場所名>&output=json
   - 応答は YDF 形式の JSON で、ResultInfo（Status=200 が正常）＋ Feature 配列
   - Feature.Geometry.Coordinates は「経度,緯度」の順のカンマ区切り文字列
   - 該当なしはエラーコード 204（HTTP ステータスまたは Error オブジェクトで返る）
   クライアントには最初の Feature の座標だけを {status:"OK", lat, lng} で返し、
   該当なしは {status:"ZERO_RESULTS"} を返す（Google Geocoding のステータス名に合わせる）。 */

// yahooGeocodeNormalize はジオコーダの生レスポンスから最初の Feature の座標を取り出す。
// 戻り値：(結果マップ, 該当ありか)。エラー応答・パース失敗は該当なしとは区別するため
// ok=false かつ zero=false を返す。
func yahooGeocodeNormalize(body []byte) (map[string]interface{}, bool, bool) {
	var yr yolpResponse
	if err := json.Unmarshal(body, &yr); err != nil {
		return nil, false, false
	}
	if yr.Error != nil {
		if yr.Error.Code == 204 {
			return map[string]interface{}{"status": "ZERO_RESULTS"}, true, false
		}
		return nil, false, false
	}
	if yr.ResultInfo.Status == 204 {
		return map[string]interface{}{"status": "ZERO_RESULTS"}, true, false
	}
	if yr.ResultInfo.Status != 0 && yr.ResultInfo.Status != 200 {
		return nil, false, false
	}
	for _, f := range yr.Feature {
		parts := strings.Split(f.Geometry.Coordinates, ",")
		if len(parts) != 2 {
			continue
		}
		lng, errLng := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
		lat, errLat := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
		if errLng != nil || errLat != nil {
			continue
		}
		return map[string]interface{}{"status": "OK", "lat": lat, "lng": lng}, true, true
	}
	return map[string]interface{}{"status": "ZERO_RESULTS"}, true, false
}

func (s *Server) handleGeocodeYahoo(w http.ResponseWriter, r *http.Request) {
	if !s.proxyPre(w, r, s.yahooAppID) {
		return
	}
	var req struct {
		Address string `json:"address"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	addr := strings.TrimSpace(req.Address)
	if addr == "" {
		writeErr(w, http.StatusBadRequest, "住所を入力してください")
		return
	}
	u := s.yahooBase + "/geocode/V1/geoCoder?appid=" + url.QueryEscape(s.yahooAppID) +
		"&query=" + url.QueryEscape(addr) + "&output=json&results=1"
	resp, err := s.upstream.Get(u)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "外部サービスに接続できませんでした")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode == 204 {
		writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ZERO_RESULTS"})
		return
	}
	if resp.StatusCode != http.StatusOK {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	out, ok, _ := yahooGeocodeNormalize(body)
	if !ok {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) handleFlightLookup(w http.ResponseWriter, r *http.Request) {
	if !s.proxyPre(w, r, s.aviationKey) {
		return
	}
	var req struct {
		Flight string `json:"flight"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	no := strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(req.Flight), " ", ""))
	if no == "" {
		writeErr(w, http.StatusBadRequest, "便名を入力してください")
		return
	}
	u := "https://api.aviationstack.com/v1/flights?access_key=" + url.QueryEscape(s.aviationKey) + "&flight_iata=" + url.QueryEscape(no)
	s.proxyGet(w, u)
}

/* ---------- NAVITIME 連携（v2.18：電車の経路・所要時間、RapidAPI 経由） ----------
   RapidAPI の「NAVITIME Route (totalnavi)」を使う。Basic プランは無料・月500リクエスト
   （ハードリミット）のため、同一区間・日時（30分単位）の結果は transit_cache に保存して
   再利用し、上流へのリクエストを節約する。キーは env RAPIDAPI_KEY にだけ置く
   （クライアントに渡らない）。v2.24：summary.move の集計値に加え、sections から
   出発/到着時刻・路線名・経由駅・区間内訳も正規化して返す。番線（start_platform）は
   仕様上「電車時刻表データ利用時のみ出力」で、RapidAPI（平均データ）では返らない。

   レスポンスのマッピング根拠（NAVITIME API 2.0 仕様書の経路例・RapidAPI playground の
   パラメータ定義、および RapidAPI 経由の実利用例で確認）：
   - 経路候補は items 配列。最初の候補の summary.move を使う
   - summary.move.time = 合計所要時間（分）、distance = 合計距離（m）、transit_count = 乗換回数
   - summary.move.fare は運賃区分ごとの合計オブジェクト（unit_0=普通運賃、unit_48=IC運賃、
     unit_1=自由席特急料金、unit_2=指定席特急料金、unit_3=グリーン特急料金、unit_128_train 等は定期券）
   - 「最低限必要となる運賃」は仕様書の案内通り、普通運賃（unit_0、無ければ unit_48）に
     sections[].transport.fare_detail[] のうち default_extra_fare=true の金額を加算して求める
     （fare_detail の id=0 は乗車券分でフラグが付かないため二重計上にはならない）
   - RapidAPI 版はバス検索不可・電車は平均時間ベース（時刻表そのものではない） */

const navitimeDefaultBase = "https://navitime-route-totalnavi.p.rapidapi.com"
const transitCacheTTL = 24 * 60 * 60 // 24時間（秒）

type transitResult struct {
	DurationMin  *int `json:"durationMin"`
	Fare         *int `json:"fare"`
	TransitCount *int `json:"transitCount"`
	DistanceM    *int `json:"distanceM"`
	Cached       bool `json:"cached"`
	/* v2.24：経路の詳細（出発・到着時刻、路線、経由駅、区間ごとの内訳）。
	   取れない項目は空（JSON では省略または null）になる */
	DepartTime string       `json:"departTime,omitempty"` // "HH:MM"
	ArriveTime string       `json:"arriveTime,omitempty"` // "HH:MM"
	DepartMin  *int         `json:"departMin"`            // 出発時刻（0時からの分）。取れない場合は null
	Lines      []string     `json:"lines,omitempty"`      // 路線名（徒歩を除く、順序保持・重複なし）
	Stations   []string     `json:"stations,omitempty"`   // 経由駅名（出発・乗換・到着＋途中駅）
	Legs       []transitLeg `json:"legs,omitempty"`
}

/*
v2.24：区間（point→point）ごとの内訳。Platform は乗車駅の番線で、NAVITIME が

	時刻表データを使う場合のみ応答に含まれる（RapidAPI の平均データでは返らない）
*/
type transitLeg struct {
	Line     string `json:"line"`
	From     string `json:"from"`
	To       string `json:"to"`
	Depart   string `json:"depart,omitempty"`   // "HH:MM"
	Arrive   string `json:"arrive,omitempty"`   // "HH:MM"
	Platform string `json:"platform,omitempty"` // 応答に含まれている場合のみ
}

type navitimeResponse struct {
	Items []struct {
		Summary struct {
			Move struct {
				Time         *float64           `json:"time"`
				Distance     *float64           `json:"distance"`
				TransitCount *int               `json:"transit_count"`
				Fare         map[string]float64 `json:"fare"`
				FromTime     string             `json:"from_time"`
				ToTime       string             `json:"to_time"`
			} `json:"move"`
		} `json:"summary"`
		Sections []struct {
			Type          string `json:"type"` // "point" | "move"
			Name          string `json:"name"` // point：駅名・地点名
			StartPlatform string `json:"start_platform"`
			GoalPlatform  string `json:"goal_platform"`
			FromTime      string `json:"from_time"` // move：出発時刻（ISO）
			ToTime        string `json:"to_time"`   // move：到着時刻（ISO）
			LineName      string `json:"line_name"` // move：路線名（徒歩は「徒歩」）
			Move          string `json:"move"`      // move：walk / local_train など
			Transport     *struct {
				Name       string `json:"name"`
				SelfName   string `json:"self_name"`
				FareDetail []struct {
					Fare             float64 `json:"fare"`
					DefaultExtraFare bool    `json:"default_extra_fare"`
				} `json:"fare_detail"`
				CallingAt []struct {
					Name string `json:"name"`
				} `json:"calling_at"`
			} `json:"transport"`
		} `json:"sections"`
	} `json:"items"`
}

/* NAVITIME の日時文字列（"2019-10-01T08:01:00+09:00"）から "HH:MM" を取り出す */
func hhmmOf(iso string) string {
	if len(iso) >= 16 && iso[10] == 'T' {
		return iso[11:16]
	}
	return ""
}

func minOfHHMM(s string) *int {
	if len(s) != 5 {
		return nil
	}
	h, err1 := strconv.Atoi(s[0:2])
	m, err2 := strconv.Atoi(s[3:5])
	if err1 != nil || err2 != nil || h < 0 || h > 47 || m < 0 || m > 59 {
		return nil
	}
	v := h*60 + m
	return &v
}

/*
navitimeNormalize は NAVITIME の生レスポンスをクライアント向けの形に正規化する。

	経路候補が無い場合は ok=false を返す。取れない項目は nil（JSON では null）になる。
*/
func navitimeNormalize(body []byte) (transitResult, bool) {
	var nr navitimeResponse
	if err := json.Unmarshal(body, &nr); err != nil || len(nr.Items) == 0 {
		return transitResult{}, false
	}
	item := nr.Items[0]
	mv := item.Summary.Move
	res := transitResult{TransitCount: mv.TransitCount}
	if mv.Time != nil {
		v := int(math.Round(*mv.Time))
		res.DurationMin = &v
	}
	if mv.Distance != nil {
		v := int(math.Round(*mv.Distance))
		res.DistanceM = &v
	}
	if len(mv.Fare) > 0 {
		base, ok := mv.Fare["unit_0"]
		if !ok {
			base, ok = mv.Fare["unit_48"]
		}
		if ok {
			extra := 0.0
			for _, sec := range item.Sections {
				if sec.Transport == nil {
					continue
				}
				for _, fd := range sec.Transport.FareDetail {
					if fd.DefaultExtraFare {
						extra += fd.Fare
					}
				}
			}
			v := int(math.Round(base + extra))
			res.Fare = &v
		}
	}
	/* v2.24：sections から区間の内訳・路線・経由駅・出発/到着時刻を取り出す。
	   sections は point（地点）と move（移動）が交互に並ぶ。point の name が駅名、
	   move の line_name / transport が路線、from_time / to_time が区間の発着時刻。
	   番線（start_platform）は時刻表データ利用時のみ含まれるため、ある場合だけ拾う */
	type navPoint struct {
		name, startPlatform, goalPlatform string
	}
	var lastPoint *navPoint
	lineSeen := map[string]bool{}
	appendStation := func(name string) {
		name = strings.TrimSpace(name)
		if name == "" || name == "start" || name == "goal" {
			return
		}
		if n := len(res.Stations); n > 0 && res.Stations[n-1] == name {
			return
		}
		if len(res.Stations) < 40 {
			res.Stations = append(res.Stations, name)
		}
	}
	for i, sec := range item.Sections {
		if sec.Type == "point" {
			p := navPoint{name: sec.Name, startPlatform: sec.StartPlatform, goalPlatform: sec.GoalPlatform}
			lastPoint = &p
			appendStation(sec.Name)
			continue
		}
		if sec.Type != "move" {
			continue
		}
		/* この move の到着 point（後続の最初の point） */
		var nextPoint *navPoint
		for j := i + 1; j < len(item.Sections); j++ {
			if item.Sections[j].Type == "point" {
				np := navPoint{name: item.Sections[j].Name, startPlatform: item.Sections[j].StartPlatform, goalPlatform: item.Sections[j].GoalPlatform}
				nextPoint = &np
				break
			}
		}
		line := ""
		if sec.Transport != nil && strings.TrimSpace(sec.Transport.SelfName) != "" {
			line = sec.Transport.SelfName
		} else if strings.TrimSpace(sec.LineName) != "" {
			line = sec.LineName
		} else if sec.Transport != nil {
			line = sec.Transport.Name
		}
		if line == "" && sec.Move == "walk" {
			line = "徒歩"
		}
		leg := transitLeg{Line: line, Depart: hhmmOf(sec.FromTime), Arrive: hhmmOf(sec.ToTime)}
		if lastPoint != nil {
			leg.From = lastPoint.name
			leg.Platform = lastPoint.startPlatform
		}
		if nextPoint != nil {
			leg.To = nextPoint.name
		}
		res.Legs = append(res.Legs, leg)
		if line != "" && line != "徒歩" && !lineSeen[line] {
			lineSeen[line] = true
			res.Lines = append(res.Lines, line)
		}
		/* 途中駅（options=railway_calling_at 指定時に transport.calling_at に入る）を
		   経由駅一覧へ、乗車駅と降車駅の間に入れる */
		if sec.Transport != nil {
			for _, ca := range sec.Transport.CallingAt {
				if ca.Name != leg.From && ca.Name != leg.To {
					appendStation(ca.Name)
				}
			}
		}
		if nextPoint != nil {
			appendStation(nextPoint.name)
		}
	}
	/* 全体の出発・到着時刻：summary.move を優先し、無ければ最初/最後の区間から取る */
	res.DepartTime = hhmmOf(mv.FromTime)
	res.ArriveTime = hhmmOf(mv.ToTime)
	if res.DepartTime == "" && len(res.Legs) > 0 {
		res.DepartTime = res.Legs[0].Depart
	}
	if res.ArriveTime == "" && len(res.Legs) > 0 {
		res.ArriveTime = res.Legs[len(res.Legs)-1].Arrive
	}
	res.DepartMin = minOfHHMM(res.DepartTime)
	return res, true
}

func transitCacheKey(startLat, startLng, goalLat, goalLng float64, date string) string {
	raw := fmt.Sprintf("%.3f,%.3f>%.3f,%.3f@%s", startLat, startLng, goalLat, goalLng, date)
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func navitimeHost(base string) string {
	if u, err := url.Parse(base); err == nil && u.Host != "" {
		return u.Host
	}
	return "navitime-route-totalnavi.p.rapidapi.com"
}

func (s *Server) navitimeGet(path, start, goal, startTime string, withCallingAt bool) ([]byte, int, error) {
	u := s.navitimeBase + path + "?start=" + url.QueryEscape(start) + "&goal=" + url.QueryEscape(goal) +
		"&start_time=" + url.QueryEscape(startTime) + "&limit=1"
	if withCallingAt {
		/* v2.24：経由する途中駅の一覧を得るため railway_calling_at を指定する */
		u += "&options=railway_calling_at"
	}
	req, err := http.NewRequest("GET", u, nil)
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("X-RapidAPI-Key", s.rapidKey)
	req.Header.Set("X-RapidAPI-Host", navitimeHost(s.navitimeBase))
	resp, err := s.upstream.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, 0, err
	}
	return body, resp.StatusCode, nil
}

/*
fetchNavitime は NAVITIME Route (totalnavi) の route_transit を呼ぶ。

	RapidAPI 上のパスは /route_transit（実利用例で確認）。404 の場合のみ NAVITIME 直 API と
	同じ /route/transit でも試す。戻り値は (本文, HTTPステータス, 通信エラー)。
	v2.24：まず options=railway_calling_at 付きで呼び、200 以外なら（オプションが
	受け付けられない場合に備えて）オプション無しで同じパスを再試行する。
*/
func (s *Server) fetchNavitime(start, goal, startTime string) ([]byte, int, error) {
	body, status, err := s.navitimeGet("/route_transit", start, goal, startTime, true)
	if err != nil {
		return nil, 0, err
	}
	if status != http.StatusOK {
		body, status, err = s.navitimeGet("/route_transit", start, goal, startTime, false)
		if err != nil {
			return nil, 0, err
		}
	}
	if status == http.StatusNotFound {
		body, status, err = s.navitimeGet("/route/transit", start, goal, startTime, false)
		if err != nil {
			return nil, 0, err
		}
	}
	return body, status, nil
}

/* ---------- AI おすすめ（v2.20、Groq） ----------
   旅行の目的地・日程・既存の予定タイトルを材料に、実在スポットの提案 {name, reason} を返す。
   キーは env GROQ_API_KEY のみ。検証用に GROQ_API_BASE で上流を差し替えられる。 */

const groqModel = "openai/gpt-oss-120b"

type aiSpot struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
}

func (s *Server) handleAIRecommend(w http.ResponseWriter, r *http.Request) {
	if !s.proxyPre(w, r, s.groqKey) {
		return
	}
	var req struct {
		TripID string `json:"tripId"`
	}
	if err := readJSON(r, &req); err != nil || strings.TrimSpace(req.TripID) == "" {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	/* 材料にできるのは、自分がメンバーの旅行だけ（他人の旅行は存在を隠して 404） */
	if _, role, err := s.tripRole(req.TripID, userID(r)); err != nil || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	t, err := s.loadTrip(req.TripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	dest := strings.TrimSpace(t.Destination)
	if dest == "" {
		dest = strings.TrimSpace(t.Name)
	}
	if dest == "" {
		writeErr(w, http.StatusBadRequest, "旅行の目的地が未設定のため、おすすめを作れません")
		return
	}
	var tripData struct {
		Items []struct {
			Title string `json:"title"`
		} `json:"items"`
	}
	_ = json.Unmarshal(t.Data, &tripData)
	titles := []string{}
	seenTitle := map[string]bool{}
	for _, it := range tripData.Items {
		title := strings.TrimSpace(it.Title)
		if title != "" && !seenTitle[title] {
			seenTitle[title] = true
			titles = append(titles, title)
		}
		if len(titles) >= 40 {
			break
		}
	}
	period := ""
	if t.Start != "" && t.End != "" {
		period = t.Start + " から " + t.End
	} else if t.Start != "" {
		period = t.Start + " から"
	}
	userPrompt := "目的地：" + dest + "\n"
	if strings.TrimSpace(t.Name) != "" && strings.TrimSpace(t.Name) != dest {
		userPrompt += "旅行名：" + strings.TrimSpace(t.Name) + "\n"
	}
	if period != "" {
		userPrompt += "日程：" + period + "\n"
	}
	if len(titles) > 0 {
		userPrompt += "すでに予定に入っている場所・スポット：" + strings.Join(titles, "、") + "\n"
	}
	userPrompt += "この旅行におすすめの観光スポットや体験を最大8件提案してください。"

	payload := map[string]interface{}{
		"model": groqModel,
		"messages": []map[string]string{
			{"role": "system", "content": "あなたは日本の旅行プランナーです。回答は必ず JSON オブジェクト {\"spots\": [{\"name\": \"スポット名\", \"reason\": \"おすすめ理由\"}]} の形式だけで返してください。実在する有名な観光スポット・体験を中心に提案し、すでに予定に入っている場所とは重複させないでください。営業時間・料金・予約可否・混雑状況など、その場で確認できない具体的な情報は断定して書かないでください。理由は各スポット1〜2文で簡潔に書いてください。"},
			{"role": "user", "content": userPrompt},
		},
		"temperature":     0.7,
		"response_format": map[string]string{"type": "json_object"},
	}
	payloadBytes, _ := json.Marshal(payload)
	httpReq, err := http.NewRequest(http.MethodPost, strings.TrimSuffix(s.groqBase, "/")+"/chat/completions", bytes.NewReader(payloadBytes))
	if err != nil {
		writeErr(w, http.StatusBadGateway, "AI サービスに接続できませんでした")
		return
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Authorization", "Bearer "+s.groqKey)
	/* LLM の応答は共有の10秒では足りないことがあるため、この呼び出し専用に長めのタイムアウトを使う */
	client := &http.Client{Timeout: 60 * time.Second}
	resp, err := client.Do(httpReq)
	if err != nil {
		writeErr(w, http.StatusBadGateway, "AI サービスに接続できませんでした")
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		writeErr(w, http.StatusBadGateway, "AI サービスでエラーが発生しました")
		return
	}
	var chat struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&chat); err != nil || len(chat.Choices) == 0 {
		writeErr(w, http.StatusBadGateway, "AI の応答を読み取れませんでした")
		return
	}
	spots := parseAISpots(chat.Choices[0].Message.Content)
	if len(spots) == 0 {
		writeErr(w, http.StatusBadGateway, "おすすめを取得できませんでした")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"spots": spots})
}

/*
parseAISpots は LLM の応答テキストから {name, reason} の配列を取り出して正規化する。

	{"spots":[...]} 形式を基本とし、素の配列やコードフェンス付きでも拾えるようにする。
*/
func parseAISpots(content string) []aiSpot {
	text := strings.TrimSpace(content)
	text = strings.TrimPrefix(text, "```json")
	text = strings.TrimPrefix(text, "```")
	text = strings.TrimSuffix(text, "```")
	text = strings.TrimSpace(text)
	var raw []aiSpot
	var obj struct {
		Spots []aiSpot `json:"spots"`
	}
	if err := json.Unmarshal([]byte(text), &obj); err == nil && len(obj.Spots) > 0 {
		raw = obj.Spots
	} else if err := json.Unmarshal([]byte(text), &raw); err != nil {
		return nil
	}
	spots := []aiSpot{}
	seen := map[string]bool{}
	for _, sp := range raw {
		name := truncRunes(strings.TrimSpace(sp.Name), 100)
		reason := truncRunes(strings.TrimSpace(sp.Reason), 300)
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		spots = append(spots, aiSpot{Name: name, Reason: reason})
		if len(spots) >= 8 {
			break
		}
	}
	return spots
}

func (s *Server) handleTransitRoute(w http.ResponseWriter, r *http.Request) {
	if !s.proxyPre(w, r, s.rapidKey) {
		return
	}
	var req struct {
		StartLat  *float64 `json:"startLat"`
		StartLng  *float64 `json:"startLng"`
		GoalLat   *float64 `json:"goalLat"`
		GoalLng   *float64 `json:"goalLng"`
		StartTime string   `json:"startTime"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	if req.StartLat == nil || req.StartLng == nil || req.GoalLat == nil || req.GoalLng == nil ||
		*req.StartLat < -90 || *req.StartLat > 90 || *req.GoalLat < -90 || *req.GoalLat > 90 ||
		*req.StartLng < -180 || *req.StartLng > 180 || *req.GoalLng < -180 || *req.GoalLng > 180 {
		writeErr(w, http.StatusBadRequest, "座標が不正です")
		return
	}
	jst := time.FixedZone("JST", 9*60*60)
	startDt := time.Now().In(jst)
	if st := strings.TrimSpace(req.StartTime); st != "" {
		parsed, err := time.ParseInLocation("2006-01-02T15:04:05", st, jst)
		if err != nil {
			writeErr(w, http.StatusBadRequest, "startTime の形式が不正です")
			return
		}
		startDt = parsed
	}
	/* キャッシュ：座標を小数3桁に丸めた区間＋日時で引く。v2.24 からは出発/到着時刻も
	   返すため、日付だけでなく時刻もキーに含める。ただし分単位まで含めるとキャッシュが
	   効かず月500件の上限を圧迫するので、時刻は30分単位に丸める（RapidAPI 版は平均時間
	   ベースで、30分程度の差では経路・所要時間はほぼ変わらない）。24時間以内の結果は再利用 */
	bucket := time.Date(startDt.Year(), startDt.Month(), startDt.Day(), startDt.Hour(), (startDt.Minute()/30)*30, 0, 0, jst)
	key := transitCacheKey(*req.StartLat, *req.StartLng, *req.GoalLat, *req.GoalLng, bucket.Format("2006-01-02T15:04"))
	var cachedBody string
	var cachedAt int64
	if err := s.db.QueryRow(`SELECT result, created_at FROM transit_cache WHERE cache_key=?`, key).Scan(&cachedBody, &cachedAt); err == nil &&
		time.Now().Unix()-cachedAt < transitCacheTTL {
		var res transitResult
		if json.Unmarshal([]byte(cachedBody), &res) == nil {
			res.Cached = true
			writeJSON(w, http.StatusOK, res)
			return
		}
	}
	coord := func(lat, lng float64) string {
		return strconv.FormatFloat(lat, 'f', 6, 64) + "," + strconv.FormatFloat(lng, 'f', 6, 64)
	}
	body, status, err := s.fetchNavitime(coord(*req.StartLat, *req.StartLng), coord(*req.GoalLat, *req.GoalLng), startDt.Format("2006-01-02T15:04:05"))
	if err != nil || status != http.StatusOK {
		writeErr(w, http.StatusBadGateway, "外部サービスでエラーが発生しました")
		return
	}
	res, ok := navitimeNormalize(body)
	if !ok {
		writeErr(w, http.StatusBadGateway, "経路が見つかりませんでした")
		return
	}
	if stored, err := json.Marshal(res); err == nil {
		_, _ = s.db.Exec(`INSERT OR REPLACE INTO transit_cache(cache_key, result, created_at) VALUES(?,?,?)`,
			key, string(stored), time.Now().Unix())
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleGoogleStart(w http.ResponseWriter, r *http.Request) {
	if !s.googleEnabled() {
		writeErr(w, http.StatusServiceUnavailable, "Googleログインは未設定です")
		return
	}
	q := url.Values{}
	q.Set("client_id", s.googleID)
	q.Set("redirect_uri", s.googleRedirect)
	q.Set("response_type", "code")
	q.Set("scope", "openid email profile")
	q.Set("state", s.signState("glogin"))
	q.Set("access_type", "online")
	q.Set("prompt", "select_account")
	http.Redirect(w, r, "https://accounts.google.com/o/oauth2/v2/auth?"+q.Encode(), http.StatusFound)
}

func (s *Server) handleGoogleCallback(w http.ResponseWriter, r *http.Request) {
	if !s.googleEnabled() {
		writeErr(w, http.StatusServiceUnavailable, "Googleログインは未設定です")
		return
	}
	fail := func(msg string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte("<!DOCTYPE html><html lang=\"ja\"><head><meta charset=\"UTF-8\"><title>ログイン失敗</title></head><body><p>" + msg + "</p><p><a href=\"/\">TabiLog に戻る</a></p></body></html>"))
	}
	if r.URL.Query().Get("error") != "" {
		fail("Googleログインがキャンセルされました")
		return
	}
	payload, ok := s.verifyState(r.URL.Query().Get("state"))
	if !ok || payload != "glogin" {
		fail("ログインの検証に失敗しました。もう一度お試しください")
		return
	}
	code := r.URL.Query().Get("code")
	if code == "" {
		fail("認可コードが取得できませんでした")
		return
	}
	client := &http.Client{Timeout: 15 * time.Second}
	form := url.Values{}
	form.Set("code", code)
	form.Set("client_id", s.googleID)
	form.Set("client_secret", s.googleSecret)
	form.Set("redirect_uri", s.googleRedirect)
	form.Set("grant_type", "authorization_code")
	tokResp, err := client.PostForm("https://oauth2.googleapis.com/token", form)
	if err != nil {
		fail("Googleとの通信に失敗しました")
		return
	}
	var tok struct {
		AccessToken string `json:"access_token"`
		Error       string `json:"error"`
	}
	err = func() error {
		defer tokResp.Body.Close()
		return json.NewDecoder(tokResp.Body).Decode(&tok)
	}()
	if err != nil || tok.AccessToken == "" {
		fail("Googleログインに失敗しました")
		return
	}
	uiReq, err := http.NewRequest("GET", "https://openidconnect.googleapis.com/v1/userinfo", nil)
	if err != nil {
		fail("Googleログインに失敗しました")
		return
	}
	uiReq.Header.Set("Authorization", "Bearer "+tok.AccessToken)
	uiResp, err := client.Do(uiReq)
	if err != nil {
		fail("Googleとの通信に失敗しました")
		return
	}
	var info struct {
		Email         string `json:"email"`
		EmailVerified bool   `json:"email_verified"`
		Name          string `json:"name"`
	}
	err = func() error {
		defer uiResp.Body.Close()
		return json.NewDecoder(uiResp.Body).Decode(&info)
	}()
	if err != nil || info.Email == "" || !info.EmailVerified {
		fail("Googleアカウントのメールアドレスが取得できませんでした")
		return
	}
	email := strings.ToLower(strings.TrimSpace(info.Email))
	var u userOut
	var suspended int
	err = s.db.QueryRow(`SELECT id, nickname, email, suspended FROM users WHERE email=?`, email).Scan(&u.ID, &u.Nickname, &u.Email, &suspended)
	if err == nil && suspended != 0 {
		fail("アカウントが停止されています")
		return
	}
	if err != nil {
		/* 新規ユーザー：Google の表示名をニックネームにし、同意日時は callback 通過時点で記録する */
		nickname := truncRunes(strings.TrimSpace(info.Name), 50)
		if nickname == "" {
			nickname = strings.Split(email, "@")[0]
		}
		hash, herr := bcrypt.GenerateFromPassword([]byte(randomID("g_")+randomID("g_")), bcrypt.DefaultCost)
		if herr != nil {
			fail("サーバーエラーが発生しました")
			return
		}
		now := time.Now().Unix()
		u = userOut{ID: randomID("u_"), Nickname: nickname, Email: email}
		if _, err := s.db.Exec(`INSERT INTO users(id, nickname, email, password_hash, agreed_at, created_at) VALUES(?,?,?,?,?,?)`,
			u.ID, u.Nickname, u.Email, string(hash), now, now); err != nil {
			fail("サーバーエラーが発生しました")
			return
		}
	}
	u.IsAdmin = s.isAdminEmail(u.Email)
	base := strings.TrimSuffix(s.publicBase, "/")
	http.Redirect(w, r, base+"/#token="+s.issueToken(u.ID), http.StatusFound)
}

/* ---------- 旅行API ---------- */

type tripOut struct {
	ID          string          `json:"id"`
	OwnerID     string          `json:"ownerId"`
	MyRole      string          `json:"myRole"`
	MemberCount int             `json:"memberCount"`
	Name        string          `json:"name"`
	Destination string          `json:"destination"`
	Start       string          `json:"start"`
	End         string          `json:"end"`
	Budget      int64           `json:"budget"`
	Memo        string          `json:"memo"`
	Data        json.RawMessage `json:"data"`
	CreatedAt   int64           `json:"createdAt"`
	UpdatedAt   int64           `json:"updatedAt"`
}

func (s *Server) loadTrip(tripID string) (*tripOut, error) {
	var t tripOut
	var data string
	err := s.db.QueryRow(`SELECT id, owner_id, name, destination, start_date, end_date, budget, memo, data, created_at, updated_at,
		(SELECT COUNT(*) FROM trip_members WHERE trip_id=trips.id) FROM trips WHERE id=?`, tripID).
		Scan(&t.ID, &t.OwnerID, &t.Name, &t.Destination, &t.Start, &t.End, &t.Budget, &t.Memo, &data, &t.CreatedAt, &t.UpdatedAt, &t.MemberCount)
	if err != nil {
		return nil, err
	}
	if data == "" {
		data = "{}"
	}
	t.Data = json.RawMessage(data)
	return &t, nil
}

// tripRole は呼び出し者の役割を返す。メンバーでなければ role="" 。
func (s *Server) tripRole(tripID, uid string) (ownerID string, role string, err error) {
	err = s.db.QueryRow(`SELECT owner_id FROM trips WHERE id=?`, tripID).Scan(&ownerID)
	if err != nil {
		return "", "", err
	}
	if ownerID == uid {
		return ownerID, "owner", nil
	}
	err = s.db.QueryRow(`SELECT role FROM trip_members WHERE trip_id=? AND user_id=?`, tripID, uid).Scan(&role)
	if err == sql.ErrNoRows {
		return ownerID, "", nil
	}
	if err != nil {
		return "", "", err
	}
	return ownerID, role, nil
}

func canEdit(role string) bool   { return role == "owner" || role == "admin" || role == "editor" }
func canManage(role string) bool { return role == "owner" || role == "admin" }

type tripInput struct {
	Name          string          `json:"name"`
	Destination   string          `json:"destination"`
	Start         string          `json:"start"`
	End           string          `json:"end"`
	Budget        int64           `json:"budget"`
	Memo          string          `json:"memo"`
	Data          json.RawMessage `json:"data"`
	BaseUpdatedAt int64           `json:"baseUpdatedAt"`
}

func normalizeTripInput(in *tripInput) (string, error) {
	in.Name = truncRunes(strings.TrimSpace(in.Name), 200)
	in.Destination = truncRunes(strings.TrimSpace(in.Destination), 200)
	in.Memo = truncRunes(in.Memo, 5000)
	data := strings.TrimSpace(string(in.Data))
	if data == "" {
		data = `{"items":[],"expenses":[],"packing":[],"accommodations":[]}`
	}
	var probe map[string]json.RawMessage
	if err := json.Unmarshal([]byte(data), &probe); err != nil {
		return "", errors.New("data が不正です")
	}
	return data, nil
}

func (s *Server) handleListTrips(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	rows, err := s.db.Query(`
		SELECT t.id FROM trips t
		WHERE t.owner_id=?
		   OR EXISTS (SELECT 1 FROM trip_members m WHERE m.trip_id=t.id AND m.user_id=?)
		ORDER BY t.updated_at DESC`, uid, uid)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()
	trips := []tripOut{}
	for _, id := range ids {
		t, err := s.loadTrip(id)
		if err != nil {
			continue
		}
		_, role, err := s.tripRole(id, uid)
		if err != nil || role == "" {
			continue
		}
		t.MyRole = role
		trips = append(trips, *t)
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"trips": trips})
}

func (s *Server) handleCreateTrip(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	var in tripInput
	if err := readJSON(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	data, err := normalizeTripInput(&in)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	now := time.Now().UnixMilli()
	id := randomID("t_")
	if _, err := s.db.Exec(`INSERT INTO trips(id, owner_id, name, destination, start_date, end_date, budget, memo, data, created_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?)`, id, uid, in.Name, in.Destination, in.Start, in.End, in.Budget, in.Memo, data, now, now); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	t, err := s.loadTrip(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	t.MyRole = "owner"
	writeJSON(w, http.StatusCreated, t)
}

func (s *Server) handleUpdateTrip(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if !canEdit(role) {
		writeErr(w, http.StatusForbidden, "閲覧専用のため編集できません")
		return
	}
	var in tripInput
	if err := readJSON(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	data, err := normalizeTripInput(&in)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	current, err := s.loadTrip(tripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if in.BaseUpdatedAt < current.UpdatedAt {
		current.MyRole = role
		writeJSON(w, http.StatusConflict, map[string]interface{}{
			"error": "サーバー側で更新されています",
			"trip":  current,
		})
		return
	}
	now := time.Now().UnixMilli()
	if now <= current.UpdatedAt {
		now = current.UpdatedAt + 1
	}
	if _, err := s.db.Exec(`UPDATE trips SET name=?, destination=?, start_date=?, end_date=?, budget=?, memo=?, data=?, updated_at=? WHERE id=?`,
		in.Name, in.Destination, in.Start, in.End, in.Budget, in.Memo, data, now, tripID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	t, err := s.loadTrip(tripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	t.MyRole = role
	writeJSON(w, http.StatusOK, t)
}

func (s *Server) handleDeleteTrip(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	ownerID, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if ownerID != uid {
		writeErr(w, http.StatusForbidden, "削除できるのはオーナーのみです")
		return
	}
	if _, err := s.db.Exec(`DELETE FROM trip_members WHERE trip_id=?`, tripID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if _, err := s.db.Exec(`DELETE FROM trips WHERE id=?`, tripID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}

/* ---------- メンバーAPI ---------- */

type memberOut struct {
	UserID   string `json:"userId"`
	Nickname string `json:"nickname"`
	Email    string `json:"email"`
	Role     string `json:"role"`
}

func validRole(role string) bool {
	return role == "admin" || role == "editor" || role == "viewer"
}

func (s *Server) handleListMembers(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	ownerID, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	members := []memberOut{}
	var ow userOut
	if err := s.db.QueryRow(`SELECT id, nickname, email FROM users WHERE id=?`, ownerID).Scan(&ow.ID, &ow.Nickname, &ow.Email); err == nil {
		members = append(members, memberOut{UserID: ow.ID, Nickname: ow.Nickname, Email: ow.Email, Role: "owner"})
	}
	rows, err := s.db.Query(`SELECT u.id, u.nickname, u.email, m.role FROM trip_members m JOIN users u ON u.id=m.user_id WHERE m.trip_id=? ORDER BY m.created_at`, tripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	defer rows.Close()
	for rows.Next() {
		var m memberOut
		if err := rows.Scan(&m.UserID, &m.Nickname, &m.Email, &m.Role); err == nil {
			members = append(members, m)
		}
	}
	/* v2.27：メールアドレスは管理権限（オーナー/管理者）がある場合のみ全員分を返す。
	   それ以外のメンバーには自分の分だけ返す（プライバシー対策） */
	if role != "owner" && role != "admin" {
		for i := range members {
			if members[i].UserID != uid {
				members[i].Email = ""
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"members": members})
}

func (s *Server) handleAddMember(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	ownerID, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "メンバーを招待できるのはオーナーと管理者のみです")
		return
	}
	var req struct {
		Email string `json:"email"`
		Role  string `json:"role"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	if !validRole(req.Role) {
		writeErr(w, http.StatusBadRequest, "役割が不正です")
		return
	}
	var target userOut
	err = s.db.QueryRow(`SELECT id, nickname, email FROM users WHERE email=?`, req.Email).Scan(&target.ID, &target.Nickname, &target.Email)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "そのメールアドレスのアカウントが見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if target.ID == ownerID {
		writeErr(w, http.StatusBadRequest, "オーナーはメンバーとして追加できません")
		return
	}
	if _, err := s.db.Exec(`INSERT INTO trip_members(trip_id, user_id, role, created_at) VALUES(?,?,?,?)
		ON CONFLICT(trip_id, user_id) DO UPDATE SET role=excluded.role`,
		tripID, target.ID, req.Role, time.Now().Unix()); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, memberOut{UserID: target.ID, Nickname: target.Nickname, Email: target.Email, Role: req.Role})
}

func (s *Server) handleUpdateMember(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	targetID := r.PathValue("userId")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "役割を変更できるのはオーナーと管理者のみです")
		return
	}
	var req struct {
		Role string `json:"role"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	if !validRole(req.Role) {
		writeErr(w, http.StatusBadRequest, "役割が不正です")
		return
	}
	res, err := s.db.Exec(`UPDATE trip_members SET role=? WHERE trip_id=? AND user_id=?`, req.Role, tripID, targetID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, http.StatusNotFound, "メンバーが見つかりません")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}

func (s *Server) handleRemoveMember(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	targetID := r.PathValue("userId")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if targetID != uid && !canManage(role) {
		writeErr(w, http.StatusForbidden, "メンバーを削除できるのはオーナーと管理者のみです")
		return
	}
	res, err := s.db.Exec(`DELETE FROM trip_members WHERE trip_id=? AND user_id=?`, tripID, targetID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, http.StatusNotFound, "メンバーが見つかりません")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}

/* ---------- 招待リンクAPI ---------- */

type inviteLinkOut struct {
	Token     string `json:"token"`
	URL       string `json:"url"`
	Role      string `json:"role"`
	CreatedAt int64  `json:"createdAt"`
}

func (s *Server) inviteURL(token string) string {
	base := strings.TrimSuffix(s.publicBase, "/")
	if base == "" {
		return ""
	}
	return base + "/#join=" + token
}

func validInviteRole(role string) bool {
	return role == "editor" || role == "viewer"
}

func (s *Server) handleCreateInviteLink(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "招待リンクを発行できるのはオーナーと管理者のみです")
		return
	}
	var req struct {
		Role string `json:"role"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	if req.Role == "" {
		req.Role = "viewer"
	}
	if !validInviteRole(req.Role) {
		writeErr(w, http.StatusBadRequest, "役割は編集者か閲覧者を指定してください")
		return
	}
	token := randomID("inv_")
	now := time.Now().Unix()
	if _, err := s.db.Exec(`INSERT INTO invite_links(token, trip_id, role, created_by, created_at, revoked) VALUES(?,?,?,?,?,0)`,
		token, tripID, req.Role, uid, now); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusCreated, inviteLinkOut{Token: token, URL: s.inviteURL(token), Role: req.Role, CreatedAt: now})
}

func (s *Server) handleListInviteLinks(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "招待リンクを表示できるのはオーナーと管理者のみです")
		return
	}
	rows, err := s.db.Query(`SELECT token, role, created_at FROM invite_links WHERE trip_id=? AND revoked=0 ORDER BY created_at DESC`, tripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	defer rows.Close()
	links := []inviteLinkOut{}
	for rows.Next() {
		var l inviteLinkOut
		if err := rows.Scan(&l.Token, &l.Role, &l.CreatedAt); err == nil {
			l.URL = s.inviteURL(l.Token)
			links = append(links, l)
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"links": links})
}

func (s *Server) handleRevokeInviteLink(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	token := r.PathValue("token")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "招待リンクを失効できるのはオーナーと管理者のみです")
		return
	}
	res, err := s.db.Exec(`UPDATE invite_links SET revoked=1 WHERE token=? AND trip_id=? AND revoked=0`, token, tripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, http.StatusNotFound, "招待リンクが見つかりません")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}


/* ---------- 見るだけ公開リンク（v2.31） ----------
   ログインなしで計画表だけを見せられるリンク。費用・支払者・予約情報・
   メンバー情報・思い出メモは公開データに含めない（publicTripView で選別する） */
type viewLinkOut struct {
	Token     string `json:"token"`
	URL       string `json:"url"`
	CreatedAt int64  `json:"createdAt"`
}

func (s *Server) viewURL(token string) string {
	base := strings.TrimSuffix(s.publicBase, "/")
	if base == "" {
		return ""
	}
	return base + "/view#v=" + token
}

func (s *Server) handleCreateViewLink(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "見るだけリンクを発行できるのはオーナーと管理者のみです")
		return
	}
	token := randomID("view_")
	now := time.Now().Unix()
	if _, err := s.db.Exec(`INSERT INTO view_links(token, trip_id, created_by, created_at, revoked) VALUES(?,?,?,?,0)`,
		token, tripID, uid, now); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusCreated, viewLinkOut{Token: token, URL: s.viewURL(token), CreatedAt: now})
}

func (s *Server) handleListViewLinks(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "見るだけリンクを表示できるのはオーナーと管理者のみです")
		return
	}
	rows, err := s.db.Query(`SELECT token, created_at FROM view_links WHERE trip_id=? AND revoked=0 ORDER BY created_at DESC`, tripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	defer rows.Close()
	links := []viewLinkOut{}
	for rows.Next() {
		var l viewLinkOut
		if err := rows.Scan(&l.Token, &l.CreatedAt); err == nil {
			l.URL = s.viewURL(l.Token)
			links = append(links, l)
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"links": links})
}

func (s *Server) handleRevokeViewLink(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	tripID := r.PathValue("id")
	token := r.PathValue("token")
	_, role, err := s.tripRole(tripID, uid)
	if err == sql.ErrNoRows || role == "" {
		writeErr(w, http.StatusNotFound, "旅行が見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if !canManage(role) {
		writeErr(w, http.StatusForbidden, "見るだけリンクを失効できるのはオーナーと管理者のみです")
		return
	}
	res, err := s.db.Exec(`UPDATE view_links SET revoked=1 WHERE token=? AND trip_id=? AND revoked=0`, token, tripID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if n, _ := res.RowsAffected(); n == 0 {
		writeErr(w, http.StatusNotFound, "見るだけリンクが見つかりません")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}

func (s *Server) handlePublicViewLink(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	var tripID string
	err := s.db.QueryRow(`SELECT trip_id FROM view_links WHERE token=? AND revoked=0`, token).Scan(&tripID)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "リンクが無効です")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	t, err := s.loadTrip(tripID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "リンクが無効です")
		return
	}
	writeJSON(w, http.StatusOK, publicTripView(t))
}

/* publicTripView は公開してよい項目だけを抜き出す（費用・支払者・割り勘・
   予約控え・持ち物・メンバー・思い出メモ・追加者スタンプは含めない） */
func publicTripView(t *tripOut) map[string]interface{} {
	var data struct {
		Items   []map[string]interface{}          `json:"items"`
		DayInfo map[string]map[string]interface{} `json:"dayInfo"`
	}
	_ = json.Unmarshal(t.Data, &data)
	keep := map[string]bool{"id": true, "date": true, "kind": true, "title": true, "genre": true, "transport": true, "startMin": true, "stayMin": true, "travelMin": true, "distanceKm": true, "memo": true}
	items := []map[string]interface{}{}
	for _, it := range data.Items {
		out := map[string]interface{}{}
		for k, v := range it {
			if keep[k] {
				out[k] = v
			}
		}
		items = append(items, out)
	}
	dayInfo := map[string]interface{}{}
	for d, di := range data.DayInfo {
		if alt, ok := di["alt"]; ok {
			dayInfo[d] = map[string]interface{}{"alt": alt}
		}
	}
	return map[string]interface{}{
		"name": t.Name, "destination": t.Destination, "start": t.Start, "end": t.End, "memo": t.Memo,
		"items": items, "dayInfo": dayInfo,
	}
}

// loadInviteLink は有効な（未失効の）招待リンクを返す。なければ sql.ErrNoRows。
func (s *Server) loadInviteLink(token string) (tripID, role string, err error) {
	err = s.db.QueryRow(`SELECT trip_id, role FROM invite_links WHERE token=? AND revoked=0`, token).Scan(&tripID, &role)
	return tripID, role, err
}

func (s *Server) handleGetInviteLink(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	token := r.PathValue("token")
	tripID, linkRole, err := s.loadInviteLink(token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "招待リンクが無効です")
		return
	}
	t, err := s.loadTrip(tripID)
	if err != nil {
		writeErr(w, http.StatusNotFound, "招待リンクが無効です")
		return
	}
	_, myRole, _ := s.tripRole(tripID, uid)
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"trip": map[string]interface{}{
			"id": t.ID, "name": t.Name, "destination": t.Destination, "start": t.Start, "end": t.End,
		},
		"role":          linkRole,
		"alreadyMember": myRole != "",
	})
}

func (s *Server) handleAcceptInviteLink(w http.ResponseWriter, r *http.Request) {
	uid := userID(r)
	token := r.PathValue("token")
	tripID, linkRole, err := s.loadInviteLink(token)
	if err != nil {
		writeErr(w, http.StatusNotFound, "招待リンクが無効です")
		return
	}
	ownerID, myRole, err := s.tripRole(tripID, uid)
	if err != nil {
		writeErr(w, http.StatusNotFound, "招待リンクが無効です")
		return
	}
	if myRole != "" {
		/* 既にメンバー（オーナー含む）ならそのまま成功 */
		writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok", "tripId": tripID, "alreadyMember": true})
		return
	}
	if _, err := s.db.Exec(`INSERT INTO trip_members(trip_id, user_id, role, created_at) VALUES(?,?,?,?)
		ON CONFLICT(trip_id, user_id) DO UPDATE SET role=excluded.role`,
		tripID, uid, linkRole, time.Now().Unix()); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	_ = ownerID
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok", "tripId": tripID, "alreadyMember": false})
}

/* ---------- 管理者API（v2.14、env ADMIN_EMAILS で有効化） ---------- */

func (s *Server) handleAdminOverview(w http.ResponseWriter, r *http.Request) {
	/* v2.20：管理画面は運営情報だけを扱う。旅行は総数のみで、一覧・タイトル・内容は出さない */
	var users, tripsN, online, openInquiries int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&users); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM trips`).Scan(&tripsN); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	/* オンライン＝最終アクセスが5分以内 */
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM users WHERE last_seen_at>=?`, time.Now().Unix()-300).Scan(&online); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM inquiries WHERE status='open'`).Scan(&openInquiries); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"users": users, "trips": tripsN, "online": online, "openInquiries": openInquiries,
	})
}

type adminUserOut struct {
	ID         string `json:"id"`
	Email      string `json:"email"`
	Name       string `json:"name"`
	CreatedAt  int64  `json:"createdAt"`
	Suspended  bool   `json:"suspended"`
	IsAdmin    bool   `json:"isAdmin"`
	TripCount  int    `json:"tripCount"`
	LastSeenAt int64  `json:"lastSeenAt"`
	Online     bool   `json:"online"`
}

func (s *Server) handleAdminUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`SELECT u.id, u.email, u.nickname, u.created_at, u.suspended,
		(SELECT COUNT(*) FROM trips WHERE owner_id=u.id) + (SELECT COUNT(*) FROM trip_members WHERE user_id=u.id),
		u.last_seen_at
		FROM users u ORDER BY u.created_at ASC, u.id ASC`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	defer rows.Close()
	onlineSince := time.Now().Unix() - 300
	users := []adminUserOut{}
	for rows.Next() {
		var u adminUserOut
		var susp int
		if err := rows.Scan(&u.ID, &u.Email, &u.Name, &u.CreatedAt, &susp, &u.TripCount, &u.LastSeenAt); err == nil {
			u.Suspended = susp != 0
			u.IsAdmin = s.isAdminEmail(u.Email)
			u.Online = u.LastSeenAt >= onlineSince
			users = append(users, u)
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"users": users})
}

func (s *Server) handleAdminSuspend(w http.ResponseWriter, r *http.Request) {
	targetID := r.PathValue("id")
	var req struct {
		Suspended bool `json:"suspended"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	var email string
	err := s.db.QueryRow(`SELECT email FROM users WHERE id=?`, targetID).Scan(&email)
	if err == sql.ErrNoRows {
		writeErr(w, http.StatusNotFound, "ユーザーが見つかりません")
		return
	}
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	if req.Suspended {
		if targetID == userID(r) {
			writeErr(w, http.StatusBadRequest, "自分自身は停止できません")
			return
		}
		if s.isAdminEmail(email) {
			writeErr(w, http.StatusBadRequest, "管理者は停止できません")
			return
		}
	}
	susp := 0
	if req.Suspended {
		susp = 1
	}
	if _, err := s.db.Exec(`UPDATE users SET suspended=? WHERE id=?`, susp, targetID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok", "suspended": req.Suspended})
}

/* ---------- お問い合わせ（v2.20、アプリ内のみ・メール通知なし） ----------
   ユーザーは自分の問い合わせだけを見られる。管理側は管理リスナーでのみ提供する。
   管理者が返信すると status=answered、ユーザーが追加返信すると open に戻る。 */

const inquiryBodyMax = 5000

type inquiryOut struct {
	ID         string `json:"id"`
	UserID     string `json:"userId"`
	UserName   string `json:"userName"`
	UserEmail  string `json:"userEmail"`
	Body       string `json:"body"`
	Status     string `json:"status"`
	CreatedAt  int64  `json:"createdAt"`
	ReplyCount int    `json:"replyCount"`
	LastAt     int64  `json:"lastActivityAt"`
}

type inquiryReplyOut struct {
	ID         string `json:"id"`
	IsAdmin    bool   `json:"isAdmin"`
	AuthorName string `json:"authorName"`
	Body       string `json:"body"`
	CreatedAt  int64  `json:"createdAt"`
}

func (s *Server) inquiryByID(id string) (inquiryOut, error) {
	var q inquiryOut
	err := s.db.QueryRow(`SELECT q.id, q.user_id, COALESCE(u.nickname, ''), COALESCE(u.email, ''), q.body, q.status, q.created_at,
		(SELECT COUNT(*) FROM inquiry_replies WHERE inquiry_id=q.id),
		COALESCE((SELECT MAX(created_at) FROM inquiry_replies WHERE inquiry_id=q.id), q.created_at)
		FROM inquiries q LEFT JOIN users u ON u.id=q.user_id WHERE q.id=?`, id).
		Scan(&q.ID, &q.UserID, &q.UserName, &q.UserEmail, &q.Body, &q.Status, &q.CreatedAt, &q.ReplyCount, &q.LastAt)
	return q, err
}

func (s *Server) inquiryReplies(id string) ([]inquiryReplyOut, error) {
	rows, err := s.db.Query(`SELECT r.id, r.is_admin, COALESCE(u.nickname, ''), r.body, r.created_at
		FROM inquiry_replies r LEFT JOIN users u ON u.id=r.author_id
		WHERE r.inquiry_id=? ORDER BY r.created_at ASC, r.id ASC`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	replies := []inquiryReplyOut{}
	for rows.Next() {
		var rp inquiryReplyOut
		var isAdmin int
		if err := rows.Scan(&rp.ID, &isAdmin, &rp.AuthorName, &rp.Body, &rp.CreatedAt); err == nil {
			rp.IsAdmin = isAdmin != 0
			replies = append(replies, rp)
		}
	}
	return replies, nil
}

func readInquiryBody(r *http.Request) (string, bool) {
	var req struct {
		Body string `json:"body"`
	}
	if err := readJSON(r, &req); err != nil {
		return "", false
	}
	body := strings.TrimSpace(req.Body)
	if body == "" || len([]rune(body)) > inquiryBodyMax {
		return "", false
	}
	return body, true
}

func (s *Server) handleListInquiries(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`SELECT q.id, q.user_id, COALESCE(u.nickname, ''), COALESCE(u.email, ''), q.body, q.status, q.created_at,
		(SELECT COUNT(*) FROM inquiry_replies WHERE inquiry_id=q.id),
		COALESCE((SELECT MAX(created_at) FROM inquiry_replies WHERE inquiry_id=q.id), q.created_at)
		FROM inquiries q LEFT JOIN users u ON u.id=q.user_id
		WHERE q.user_id=? ORDER BY COALESCE((SELECT MAX(created_at) FROM inquiry_replies WHERE inquiry_id=q.id), q.created_at) DESC`, userID(r))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	defer rows.Close()
	list := []inquiryOut{}
	for rows.Next() {
		var q inquiryOut
		if err := rows.Scan(&q.ID, &q.UserID, &q.UserName, &q.UserEmail, &q.Body, &q.Status, &q.CreatedAt, &q.ReplyCount, &q.LastAt); err == nil {
			list = append(list, q)
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"inquiries": list})
}

func (s *Server) handleCreateInquiry(w http.ResponseWriter, r *http.Request) {
	body, ok := readInquiryBody(r)
	if !ok {
		writeErr(w, http.StatusBadRequest, "お問い合わせ内容を入力してください（5000文字まで）")
		return
	}
	id := randomID("inq_")
	if _, err := s.db.Exec(`INSERT INTO inquiries(id, user_id, body, status, created_at) VALUES(?,?,?,'open',?)`,
		id, userID(r), body, time.Now().Unix()); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	q, err := s.inquiryByID(id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]interface{}{"inquiry": q})
}

/* 自分の問い合わせでなければ存在自体を隠す（404） */
func (s *Server) ownInquiry(w http.ResponseWriter, r *http.Request) (inquiryOut, bool) {
	q, err := s.inquiryByID(r.PathValue("id"))
	if err != nil || q.UserID != userID(r) {
		writeErr(w, http.StatusNotFound, "お問い合わせが見つかりません")
		return inquiryOut{}, false
	}
	return q, true
}

func (s *Server) handleGetInquiry(w http.ResponseWriter, r *http.Request) {
	q, ok := s.ownInquiry(w, r)
	if !ok {
		return
	}
	replies, err := s.inquiryReplies(q.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"inquiry": q, "replies": replies})
}

func (s *Server) handleInquiryReply(w http.ResponseWriter, r *http.Request) {
	q, ok := s.ownInquiry(w, r)
	if !ok {
		return
	}
	body, valid := readInquiryBody(r)
	if !valid {
		writeErr(w, http.StatusBadRequest, "返信内容を入力してください（5000文字まで）")
		return
	}
	if _, err := s.db.Exec(`INSERT INTO inquiry_replies(id, inquiry_id, author_id, is_admin, body, created_at) VALUES(?,?,?,0,?,?)`,
		randomID("inr_"), q.ID, userID(r), body, time.Now().Unix()); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	/* ユーザーが追加返信したら未対応（open）に戻す */
	if _, err := s.db.Exec(`UPDATE inquiries SET status='open' WHERE id=?`, q.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}

func (s *Server) handleAdminInquiries(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.Query(`SELECT q.id, q.user_id, COALESCE(u.nickname, ''), COALESCE(u.email, ''), q.body, q.status, q.created_at,
		(SELECT COUNT(*) FROM inquiry_replies WHERE inquiry_id=q.id),
		COALESCE((SELECT MAX(created_at) FROM inquiry_replies WHERE inquiry_id=q.id), q.created_at)
		FROM inquiries q LEFT JOIN users u ON u.id=q.user_id
		ORDER BY (q.status='open') DESC, COALESCE((SELECT MAX(created_at) FROM inquiry_replies WHERE inquiry_id=q.id), q.created_at) DESC`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	defer rows.Close()
	list := []inquiryOut{}
	for rows.Next() {
		var q inquiryOut
		if err := rows.Scan(&q.ID, &q.UserID, &q.UserName, &q.UserEmail, &q.Body, &q.Status, &q.CreatedAt, &q.ReplyCount, &q.LastAt); err == nil {
			list = append(list, q)
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"inquiries": list})
}

func (s *Server) handleAdminInquiry(w http.ResponseWriter, r *http.Request) {
	q, err := s.inquiryByID(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "お問い合わせが見つかりません")
		return
	}
	replies, err := s.inquiryReplies(q.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"inquiry": q, "replies": replies})
}

func (s *Server) handleAdminInquiryReply(w http.ResponseWriter, r *http.Request) {
	q, err := s.inquiryByID(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "お問い合わせが見つかりません")
		return
	}
	body, valid := readInquiryBody(r)
	if !valid {
		writeErr(w, http.StatusBadRequest, "返信内容を入力してください（5000文字まで）")
		return
	}
	if _, err := s.db.Exec(`INSERT INTO inquiry_replies(id, inquiry_id, author_id, is_admin, body, created_at) VALUES(?,?,?,1,?,?)`,
		randomID("inr_"), q.ID, userID(r), body, time.Now().Unix()); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	/* 管理者が返信したら対応済み（answered）にする */
	if _, err := s.db.Exec(`UPDATE inquiries SET status='answered' WHERE id=?`, q.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
}

func (s *Server) handleAdminInquiryStatus(w http.ResponseWriter, r *http.Request) {
	q, err := s.inquiryByID(r.PathValue("id"))
	if err != nil {
		writeErr(w, http.StatusNotFound, "お問い合わせが見つかりません")
		return
	}
	var req struct {
		Status string `json:"status"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, http.StatusBadRequest, "リクエストが不正です")
		return
	}
	if req.Status != "open" && req.Status != "answered" && req.Status != "closed" {
		writeErr(w, http.StatusBadRequest, "ステータスが不正です")
		return
	}
	if _, err := s.db.Exec(`UPDATE inquiries SET status=? WHERE id=?`, req.Status, q.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "サーバーエラーが発生しました")
		return
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok", "inquiryStatus": req.Status})
}

/* ---------- 起動 ---------- */

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "SAMEORIGIN")
		w.Header().Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

/*
blockAdminPaths は公開リスナーで管理系パスを 404 にする前段ミドルウェア（v2.20）。

	FileServer が web/admin.html を配信してしまうことも、ここで防ぐ。
*/
func blockAdminPaths(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/admin" || r.URL.Path == "/admin.html" || strings.HasPrefix(r.URL.Path, "/api/admin/") {
			http.NotFound(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func noCache(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		next.ServeHTTP(w, r)
	})
}

func envOr(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

/* detectTailnetIP はこのマシンの tailnet IPv4（100.64.0.0/10）を探して返す。無ければ空文字。 */
func detectTailnetIP() string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return ""
	}
	for _, a := range addrs {
		var ip net.IP
		switch v := a.(type) {
		case *net.IPNet:
			ip = v.IP
		case *net.IPAddr:
			ip = v.IP
		}
		if ip4 := ip.To4(); ip4 != nil && ip4[0] == 100 && ip4[1] >= 64 && ip4[1] <= 127 {
			return ip4.String()
		}
	}
	return ""
}

/*
startAdminListener は管理専用リスナーを起動する。

	バインド先は env ADMIN_BIND を優先し、無ければ検出した tailnet IP の :18084。
	検出・バインドに失敗しても本体は止めず、管理リスナーなしで継続する。
	tailnet 内は WireGuard で暗号化されるため、HTTP のまま運用する。
*/
func startAdminListener(handler http.Handler) {
	addr := os.Getenv("ADMIN_BIND")
	if addr == "" {
		ip := detectTailnetIP()
		if ip == "" {
			log.Printf("管理リスナー: tailnet IP が検出できないため無効です（env ADMIN_BIND で指定できます）")
			return
		}
		addr = ip + ":18084"
	}
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Printf("管理リスナー: %s にバインドできませんでした（管理ページなしで継続します）: %v", addr, err)
		return
	}
	log.Printf("TabiLog admin listening on %s (tailnet only)", addr)
	go func() {
		srv := &http.Server{Handler: securityHeaders(handler)}
		if err := srv.Serve(ln); err != nil {
			log.Printf("管理リスナーが終了しました: %v", err)
		}
	}()
}

func main() {
	jwtKey := os.Getenv("JWT_SIGNING_KEY")
	if len(jwtKey) < 32 {
		log.Fatal("JWT_SIGNING_KEY が未設定か短すぎます（32文字以上必要）")
	}
	dbPath := envOr("DATABASE_PATH", "./tabilog.db")
	db, err := sql.Open("sqlite3", dbPath+"?_journal_mode=WAL&_busy_timeout=5000")
	if err != nil {
		log.Fatal(err)
	}
	db.SetMaxOpenConns(1)
	schema := `
	CREATE TABLE IF NOT EXISTS users(
		id TEXT PRIMARY KEY,
		nickname TEXT NOT NULL,
		email TEXT NOT NULL UNIQUE,
		password_hash TEXT NOT NULL,
		agreed_at INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS trips(
		id TEXT PRIMARY KEY,
		owner_id TEXT NOT NULL,
		name TEXT NOT NULL DEFAULT '',
		destination TEXT NOT NULL DEFAULT '',
		start_date TEXT NOT NULL DEFAULT '',
		end_date TEXT NOT NULL DEFAULT '',
		budget INTEGER NOT NULL DEFAULT 0,
		memo TEXT NOT NULL DEFAULT '',
		data TEXT NOT NULL DEFAULT '{}',
		created_at INTEGER NOT NULL,
		updated_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS trip_members(
		trip_id TEXT NOT NULL,
		user_id TEXT NOT NULL,
		role TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		PRIMARY KEY(trip_id, user_id)
	);
	CREATE INDEX IF NOT EXISTS idx_members_user ON trip_members(user_id);
	CREATE TABLE IF NOT EXISTS invite_links(
		token TEXT PRIMARY KEY,
		trip_id TEXT NOT NULL,
		role TEXT NOT NULL,
		created_by TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		revoked INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX IF NOT EXISTS idx_invite_trip ON invite_links(trip_id);
	CREATE TABLE IF NOT EXISTS view_links(
		token TEXT PRIMARY KEY,
		trip_id TEXT NOT NULL,
		created_by TEXT NOT NULL,
		created_at INTEGER NOT NULL,
		revoked INTEGER NOT NULL DEFAULT 0
	);
	CREATE INDEX IF NOT EXISTS idx_view_trip ON view_links(trip_id);
	CREATE TABLE IF NOT EXISTS password_resets(
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL,
		token_hash TEXT NOT NULL,
		expires_at INTEGER NOT NULL,
		used_at INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_password_resets_user ON password_resets(user_id);
	CREATE INDEX IF NOT EXISTS idx_password_resets_hash ON password_resets(token_hash);
	CREATE TABLE IF NOT EXISTS transit_cache(
		cache_key TEXT PRIMARY KEY,
		result TEXT NOT NULL,
		created_at INTEGER NOT NULL
	);
	CREATE TABLE IF NOT EXISTS inquiries(
		id TEXT PRIMARY KEY,
		user_id TEXT NOT NULL,
		body TEXT NOT NULL,
		status TEXT NOT NULL DEFAULT 'open',
		created_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_inquiries_user ON inquiries(user_id);
	CREATE INDEX IF NOT EXISTS idx_inquiries_status ON inquiries(status);
	CREATE TABLE IF NOT EXISTS inquiry_replies(
		id TEXT PRIMARY KEY,
		inquiry_id TEXT NOT NULL,
		author_id TEXT NOT NULL,
		is_admin INTEGER NOT NULL DEFAULT 0,
		body TEXT NOT NULL,
		created_at INTEGER NOT NULL
	);
	CREATE INDEX IF NOT EXISTS idx_inquiry_replies_inquiry ON inquiry_replies(inquiry_id);
	`
	if _, err := db.Exec(schema); err != nil {
		log.Fatal(err)
	}
	/* v2.14：users.suspended の冪等移行（既存 DB にカラムが無ければ追加する） */
	{
		rows, err := db.Query(`PRAGMA table_info(users)`)
		if err != nil {
			log.Fatal(err)
		}
		found := false
		for rows.Next() {
			var cid int
			var name, colType string
			var notNull, pk int
			var dflt sql.NullString
			if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err == nil && name == "suspended" {
				found = true
			}
		}
		rows.Close()
		if !found {
			if _, err := db.Exec(`ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0`); err != nil {
				log.Fatal(err)
			}
		}
	}
	/* v2.20：users.last_seen_at の冪等移行（オンライン表示用、0＝未記録） */
	{
		rows, err := db.Query(`PRAGMA table_info(users)`)
		if err != nil {
			log.Fatal(err)
		}
		found := false
		for rows.Next() {
			var cid int
			var name, colType string
			var notNull, pk int
			var dflt sql.NullString
			if err := rows.Scan(&cid, &name, &colType, &notNull, &dflt, &pk); err == nil && name == "last_seen_at" {
				found = true
			}
		}
		rows.Close()
		if !found {
			if _, err := db.Exec(`ALTER TABLE users ADD COLUMN last_seen_at INTEGER NOT NULL DEFAULT 0`); err != nil {
				log.Fatal(err)
			}
		}
	}
	adminEmails := map[string]bool{}
	for _, e := range strings.Split(os.Getenv("ADMIN_EMAILS"), ",") {
		if e = strings.ToLower(strings.TrimSpace(e)); e != "" {
			adminEmails[e] = true
		}
	}

	s := &Server{
		db:            db,
		jwtKey:        []byte(jwtKey),
		publicBase:    envOr("PUBLIC_BASE_URL", ""),
		loginLimiter:  newRateLimiter(),
		regLimiter:    newRateLimiter(),
		forgotLimiter: newRateLimiter(),
		smtpHost:      os.Getenv("SMTP_HOST"),
		smtpPort: func() int {
			p, err := strconv.Atoi(envOr("SMTP_PORT", "587"))
			if err != nil || p <= 0 {
				return 587
			}
			return p
		}(),
		smtpUser:       os.Getenv("SMTP_USER"),
		smtpPass:       os.Getenv("SMTP_PASS"),
		smtpFrom:       os.Getenv("SMTP_FROM"),
		googleID:       os.Getenv("GOOGLE_CLIENT_ID"),
		googleSecret:   os.Getenv("GOOGLE_CLIENT_SECRET"),
		googleRedirect: envOr("GOOGLE_REDIRECT_URL", "https://nserver.taila9210d.ts.net/tabilog/auth/google/callback"),
		mapsKey:        os.Getenv("GOOGLE_MAPS_API_KEY"),
		aviationKey:    os.Getenv("AVIATIONSTACK_API_KEY"),
		rapidKey:       os.Getenv("RAPIDAPI_KEY"),
		navitimeBase:   envOr("NAVITIME_API_BASE", navitimeDefaultBase),
		yahooAppID:     os.Getenv("YAHOO_APP_ID"),
		yahooBase:      envOr("YAHOO_API_BASE", yahooDefaultBase),
		groqKey:        os.Getenv("GROQ_API_KEY"),
		groqBase:       envOr("GROQ_API_BASE", "https://api.groq.com/openai/v1"),
		proxyLimiter:   newRateLimiter(),
		upstream:       &http.Client{Timeout: 10 * time.Second},
		adminEmails:    adminEmails,
	}

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]interface{}{"status": "ok"})
	})
	mux.HandleFunc("POST /api/auth/register", s.handleRegister)
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/forgot-password", s.handleForgotPassword)
	mux.HandleFunc("POST /api/auth/reset-password", s.handleResetPassword)
	mux.HandleFunc("GET /api/auth/me", s.auth(s.handleMe))
	mux.HandleFunc("GET /api/config", s.handleConfig)
	mux.HandleFunc("GET /auth/google/start", s.handleGoogleStart)
	mux.HandleFunc("GET /auth/google/callback", s.handleGoogleCallback)
	mux.HandleFunc("GET /api/trips", s.auth(s.handleListTrips))
	mux.HandleFunc("POST /api/trips", s.auth(s.handleCreateTrip))
	mux.HandleFunc("PUT /api/trips/{id}", s.auth(s.handleUpdateTrip))
	mux.HandleFunc("DELETE /api/trips/{id}", s.auth(s.handleDeleteTrip))
	mux.HandleFunc("GET /api/trips/{id}/members", s.auth(s.handleListMembers))
	mux.HandleFunc("POST /api/trips/{id}/members", s.auth(s.handleAddMember))
	mux.HandleFunc("PUT /api/trips/{id}/members/{userId}", s.auth(s.handleUpdateMember))
	mux.HandleFunc("DELETE /api/trips/{id}/members/{userId}", s.auth(s.handleRemoveMember))
	mux.HandleFunc("POST /api/trips/{id}/invite-links", s.auth(s.handleCreateInviteLink))
	mux.HandleFunc("GET /api/trips/{id}/invite-links", s.auth(s.handleListInviteLinks))
	mux.HandleFunc("DELETE /api/trips/{id}/invite-links/{token}", s.auth(s.handleRevokeInviteLink))
	mux.HandleFunc("GET /api/invite-links/{token}", s.auth(s.handleGetInviteLink))
	mux.HandleFunc("POST /api/invite-links/{token}/accept", s.auth(s.handleAcceptInviteLink))
	mux.HandleFunc("POST /api/trips/{id}/view-links", s.auth(s.handleCreateViewLink))
	mux.HandleFunc("GET /api/trips/{id}/view-links", s.auth(s.handleListViewLinks))
	mux.HandleFunc("DELETE /api/trips/{id}/view-links/{token}", s.auth(s.handleRevokeViewLink))
	mux.HandleFunc("GET /api/view-links/{token}", s.handlePublicViewLink)
	mux.HandleFunc("POST /api/maps/places", s.auth(s.handleMapsPlaces))
	mux.HandleFunc("POST /api/maps/directions", s.auth(s.handleMapsDirections))
	mux.HandleFunc("POST /api/maps/geocode", s.auth(s.handleMapsGeocode))
	mux.HandleFunc("POST /api/flights/lookup", s.auth(s.handleFlightLookup))
	mux.HandleFunc("POST /api/transit/route", s.auth(s.handleTransitRoute))
	mux.HandleFunc("POST /api/ai/recommend", s.auth(s.handleAIRecommend))
	/* お問い合わせ（v2.20）：ユーザー側は本人のものだけ。管理側は管理リスナーのみ */
	mux.HandleFunc("GET /api/inquiries", s.auth(s.handleListInquiries))
	mux.HandleFunc("POST /api/inquiries", s.auth(s.handleCreateInquiry))
	mux.HandleFunc("GET /api/inquiries/{id}", s.auth(s.handleGetInquiry))
	mux.HandleFunc("POST /api/inquiries/{id}/replies", s.auth(s.handleInquiryReply))
	/* v2.20：管理 API と管理ページは公開リスナーでは提供しない（認証以前に到達不可＝404）。
	   管理系は tailnet 専用リスナー（adminMux）でのみ提供する。塞ぎ方はルート登録ではなく
	   公開リスナー全体の前段ミドルウェア（blockAdminPaths）で行う（下記）。 */
	mux.HandleFunc("GET /manifest.webmanifest", func(w http.ResponseWriter, r *http.Request) {
		/* FileServer の MIME 推定に頼らず、PWA 用の Content-Type を明示する */
		w.Header().Set("Content-Type", "application/manifest+json")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, "web/manifest.webmanifest")
	})
	mux.HandleFunc("GET /sw.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, "web/sw.js")
	})
	/* 紹介ページとプライバシーポリシー：ログイン不要の公開ページ（OAuth 同意画面の公開用 URL） */
	mux.HandleFunc("GET /home", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, "web/home.html")
	})
	mux.HandleFunc("GET /privacy", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, "web/privacy.html")
	})
	/* パスワード再設定ページ：再設定リンク（?token=...）から開く、ログイン不要の単体ページ */
	mux.HandleFunc("GET /reset", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, "web/reset.html")
	})
	/* 見るだけ公開リンクの閲覧ページ：ログイン不要 */
	mux.HandleFunc("GET /view", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, "web/view.html")
	})
	mux.Handle("GET /", noCache(http.FileServer(http.Dir("web"))))

	/* ---------- 管理リスナー（v2.20、tailnet 専用） ----------
	   管理ページ（/admin）と管理 API（/api/admin/*）は、tailnet IP にバインドした
	   第2リスナーでのみ提供する。公開側（Funnel）からは到達できない。
	   管理ページのログインに必要な認証エンドポイントだけは管理側にも置く。 */
	adminMux := http.NewServeMux()
	serveAdminPage := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, "web/admin.html")
	}
	adminMux.HandleFunc("GET /admin", serveAdminPage)
	adminMux.HandleFunc("GET /admin.html", serveAdminPage)
	/* 管理ページが参照するアイコンだけは管理側でも配信する（他の静的ファイル・通常 API は 404） */
	for _, f := range []string{"favicon.ico", "favicon-32.png", "icon-512.png"} {
		name := f
		adminMux.HandleFunc("GET /"+name, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Cache-Control", "no-cache")
			http.ServeFile(w, r, "web/"+name)
		})
	}
	adminMux.HandleFunc("POST /api/auth/login", s.handleLogin)
	adminMux.HandleFunc("GET /api/auth/me", s.auth(s.handleMe))
	adminMux.HandleFunc("GET /api/admin/overview", s.auth(s.admin(s.handleAdminOverview)))
	adminMux.HandleFunc("GET /api/admin/users", s.auth(s.admin(s.handleAdminUsers)))
	adminMux.HandleFunc("POST /api/admin/users/{id}/suspend", s.auth(s.admin(s.handleAdminSuspend)))
	adminMux.HandleFunc("POST /api/admin/users/{id}/reset-link", s.auth(s.admin(s.handleAdminResetLink)))
	/* v2.20：旅行エンドポイントは管理側にも置かない（旅行の内容は管理画面で扱わない）。
	   お問い合わせの管理は管理リスナーでのみ提供する */
	adminMux.HandleFunc("GET /api/admin/inquiries", s.auth(s.admin(s.handleAdminInquiries)))
	adminMux.HandleFunc("GET /api/admin/inquiries/{id}", s.auth(s.admin(s.handleAdminInquiry)))
	adminMux.HandleFunc("POST /api/admin/inquiries/{id}/replies", s.auth(s.admin(s.handleAdminInquiryReply)))
	adminMux.HandleFunc("POST /api/admin/inquiries/{id}/status", s.auth(s.admin(s.handleAdminInquiryStatus)))
	startAdminListener(adminMux)

	addr := envOr("LISTEN_ADDR", "127.0.0.1:18082")
	log.Printf("TabiLog server listening on %s (db=%s)", addr, dbPath)
	srv := &http.Server{Addr: addr, Handler: securityHeaders(blockAdminPaths(mux))}
	if err := srv.ListenAndServe(); err != nil {
		log.Fatal(err)
	}
}
