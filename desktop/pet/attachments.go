package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"github.com/egoist/mygo"
)

// UploadAttachment 只接收页面实际拿到的 File 内容，不开放按本机路径读文件的接口。
func (Pet) UploadAttachment(ctx context.Context, name string, size int, src *mygo.Source[[]byte]) (string, error) {
	if size <= 0 || size > 10<<20 {
		return "", errors.New("附件为空或超过 10 MiB")
	}
	var data bytes.Buffer
	for part, err := range src.Values() {
		if err != nil {
			return "", err
		}
		if len(part) > size-data.Len() {
			return "", errors.New("附件大小变化，请重新拖入")
		}
		data.Write(part)
	}
	if data.Len() != size {
		return "", errors.New("附件读取不完整")
	}
	return app.hub.uploadAttachment(ctx, filepath.Base(name), data.Bytes())
}

func (h *Hub) uploadAttachment(ctx context.Context, name string, data []byte) (string, error) {
	ext := strings.ToLower(filepath.Ext(name))
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif":
		switch http.DetectContentType(data) {
		case "image/png", "image/gif", "image/jpeg", "image/webp":
		default:
			return "", errors.New("图片格式不支持")
		}
	default:
		if len(data) > 100<<10 || !utf8.Valid(data) || bytes.IndexByte(data, 0) >= 0 {
			return "", errors.New("文本须为 UTF-8，单个最多 100 KiB")
		}
	}
	hub, token := h.base()
	if token == "" {
		return "", errors.New("还没连上玄武中心")
	}
	var body bytes.Buffer
	w := multipart.NewWriter(&body)
	part, err := w.CreateFormFile("file", name)
	if err != nil {
		return "", err
	}
	if _, err = part.Write(data); err != nil {
		return "", err
	}
	if err = w.Close(); err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, hub+"/api/app/uploads", &body)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", w.FormDataContentType())
	res, err := h.client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	resp, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if res.StatusCode >= 300 {
		return "", hubError(res.StatusCode, resp)
	}
	var item struct{ ID string }
	if json.Unmarshal(resp, &item) != nil || item.ID == "" {
		return "", errors.New("中心没有返回附件 ID")
	}
	return item.ID, nil
}

func (Pet) SayWithAttachments(ctx context.Context, text string, ids []string) error {
	if len(ids) == 0 || len(ids) > 10 {
		return errors.New("每条消息可带 1 至 10 个附件")
	}
	return app.hub.say(ctx, map[string]any{"text": text, "attachments": ids})
}
