package main

/*
#cgo LDFLAGS: -framework UserNotifications -framework Foundation
int xuanwuNoticeStatus(void);
*/
import "C"

func noticeStatus() string {
	switch C.xuanwuNoticeStatus() {
	case 1:
		return "undetermined"
	case 2:
		return "denied"
	case 3:
		return "ok"
	default:
		return "unavailable"
	}
}
