package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/egoist/mygo"
)

type noticeRequest struct{ Title, Body, URL string }

func noticeURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil && strings.HasPrefix(u.Fragment, "/")
}

func clickedNotice(id string) {
	if id == chatNoticeID {
		openChatNotice()
		return
	}
	// ID 由系统随通知保存，重启后仍能找到原页面。
	prefix, raw, ok := strings.Cut(id, "|")
	if ok && strings.HasPrefix(prefix, "xuanwu-") && noticeURL(raw) {
		if err := mygo.Shell.OpenExternal(raw); err != nil {
			log.Print(err)
		}
	}
}

func serveNotices() error {
	dir := configDir()
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	lock, err := os.OpenFile(filepath.Join(dir, "notices.lock"), os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return err
	}
	path := filepath.Join(dir, "notices.sock")
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	defer listener.Close()
	if err := os.Chmod(path, 0600); err != nil {
		return err
	}
	if runtime.GOOS == "darwin" {
		if exe, err := os.Executable(); err == nil && strings.HasSuffix(exe, ".app/Contents/MacOS/xuanwu-pet") {
			if err := os.WriteFile(filepath.Join(dir, "notices-app"), []byte(strings.TrimSuffix(exe, "/Contents/MacOS/xuanwu-pet")), 0600); err != nil {
				log.Print(err)
			}
		}
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /status", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, noticeStatus())
	})
	mux.HandleFunc("POST /notify", func(w http.ResponseWriter, r *http.Request) {
		var req noticeRequest
		if json.NewDecoder(http.MaxBytesReader(w, r.Body, 65536)).Decode(&req) != nil || !noticeURL(req.URL) {
			http.Error(w, "invalid notification", 400)
			return
		}
		state := noticeStatus()
		if state == "denied" || state == "unavailable" {
			fmt.Fprint(w, state)
			return
		}
		if runtime.GOOS == "linux" {
			req.Body = html.EscapeString(req.Body)
		}
		n := mygo.NewNotification(mygo.NotificationOptions{ID: "xuanwu-" + rand.Text() + "|" + req.URL, Title: req.Title, Body: req.Body})
		done := make(chan error, 1)
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
			defer cancel()
			done <- n.ShowContext(ctx)
		}()
		var asking <-chan time.Time
		if state == "undetermined" {
			asking = time.After(1500 * time.Millisecond)
		}
		select {
		case err := <-done:
			if errors.Is(err, mygo.ErrNotificationsDenied) {
				fmt.Fprint(w, "denied")
			} else if err != nil {
				http.Error(w, err.Error(), 500)
			} else {
				fmt.Fprint(w, "shown")
			}
		case <-asking:
			fmt.Fprint(w, "asking")
		}
	})
	server := &http.Server{Handler: mux, ReadTimeout: 5 * time.Second, IdleTimeout: 10 * time.Second}
	return server.Serve(listener)
}
