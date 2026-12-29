package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestWorkspaceSessionOrigin(t *testing.T) {
	core := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Sec-Xuanwu-Workspace")
		if r.URL.Path == "/api/subject" && origin != "1" || r.URL.Path != "/api/subject" && origin != "" {
			t.Errorf("unexpected workspace marker for %s: %q", r.URL.Path, origin)
		}
	}))
	defer core.Close()
	bridge := newWorkspaceAPI(core.URL, t.TempDir())
	for _, path := range []string{"/api/subject", "/api/say"} {
		req := httptest.NewRequest(http.MethodPost, "mygo://localhost"+path, strings.NewReader("{}"))
		req.Header.Set("Sec-Xuanwu-Workspace", "from-page")
		res := httptest.NewRecorder()
		bridge.ServeHTTP(res, req)
		if res.Code != 200 {
			t.Fatal(res.Code)
		}
	}
}
