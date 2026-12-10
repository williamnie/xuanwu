#import <UserNotifications/UserNotifications.h>

// 由本机请求处理线程调用，查询权限时不触发系统授权弹窗。
int xuanwuNoticeStatus(void) {
    @autoreleasepool {
        dispatch_semaphore_t ready = dispatch_semaphore_create(0);
        __block int state = 0;
        [[UNUserNotificationCenter currentNotificationCenter] getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
            if (settings.authorizationStatus == UNAuthorizationStatusNotDetermined) state = 1;
            else if (settings.authorizationStatus == UNAuthorizationStatusDenied ||
                     settings.alertSetting != UNNotificationSettingEnabled || settings.alertStyle == UNAlertStyleNone) state = 2;
            else state = 3;
            dispatch_semaphore_signal(ready);
        }];
        long timeout = dispatch_semaphore_wait(ready, dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC));
        dispatch_release(ready);
        return timeout ? 0 : state;
    }
}
