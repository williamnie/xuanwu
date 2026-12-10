package main

import "github.com/egoist/mygo"

func noticeStatus() string {
	if mygo.NotificationsSupported() {
		return "ok"
	}
	return "unavailable"
}
