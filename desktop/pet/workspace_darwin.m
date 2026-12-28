#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

@interface XuanwuDragArea : NSView {
    id monitor;
    NSUInteger press;
}
@end
@implementation XuanwuDragArea
// 只响应本窗口真实的按下事件。让 WebKit 判断空白位置，收起侧栏、滚动和
// 窄屏抽屉都不需要同步坐标，也不向工作台开放 MyGo 的特权接口。
- (void)viewDidMoveToWindow {
    [super viewDidMoveToWindow];
    if (monitor) {
        [NSEvent removeMonitor:monitor];
        monitor = nil;
        press++;
    }
    if (!self.window) return;
    __block XuanwuDragArea *area = self; // 非 ARC，避免监视器持有视图
    monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskLeftMouseDown | NSEventMaskLeftMouseUp
        handler:^NSEvent *(NSEvent *event) {
            [area checkSidebar:event];
            return event;
        }];
}

- (void)dealloc {
    if (monitor) [NSEvent removeMonitor:monitor];
    [super dealloc];
}

- (void)checkSidebar:(NSEvent *)event {
    NSUInteger ticket = ++press;
    NSWindow *window = self.window;
    if (event.type != NSEventTypeLeftMouseDown || event.window != window ||
        (event.modifierFlags & NSEventModifierFlagControl) || (window.styleMask & NSWindowStyleMaskFullScreen)) return;
    for (NSView *child in window.contentView.subviews) {
        if (![child isKindOfClass:WKWebView.class]) continue;
        WKWebView *web = (WKWebView *)child;
        NSPoint p = [web convertPoint:event.locationInWindow fromView:nil];
        if (!web.isFlipped) p.y = NSHeight(web.bounds) - p.y;
        // 顶部系统按钮留给 AppKit，侧栏最宽为窄屏抽屉的 315px。
        if (p.x > 315 * web.pageZoom || (p.y < 40 && p.x < 80)) return;
        NSString *hit = [NSString stringWithFormat:
            @"(() => { const x = %f, y = %f, el = document.elementFromPoint(x, y);"
             "if (!el?.closest('.desk-nav') || el.closest('button,a,input,select,textarea,summary,[role=button],.agent-menu,.agent-search')) return false;"
             "const scroll = el.closest('.desk-list,.agent-scroll');"
             "return !scroll || scroll.scrollHeight <= scroll.clientHeight || x < scroll.getBoundingClientRect().right - 12; })()",
             p.x / web.pageZoom, p.y / web.pageZoom];
        [web evaluateJavaScript:hit inFrame:nil inContentWorld:WKContentWorld.defaultClientWorld
            completionHandler:^(id blank, NSError *error) {
                if (ticket != self->press || error || ![blank boolValue] || !(NSEvent.pressedMouseButtons & 1)) return;
                [window performWindowDragWithEvent:event];
            }];
        return;
    }
}

- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)mouseDown:(NSEvent *)event {
    if (event.clickCount == 2) [self.window performZoom:nil];
    else [self.window performWindowDragWithEvent:event];
}
@end

void xuanwuDragArea(uintptr_t handle) {
    NSWindow *window = (NSWindow *)handle;
    NSView *content = window.contentView;
    NSRect bounds = content.bounds;
    // 顶栏两侧给系统按钮、侧边栏和详情抽屉留位置。
    CGFloat y = content.isFlipped ? 0 : NSHeight(bounds) - 36;
    NSRect frame = NSMakeRect(296, y, MAX(0, NSWidth(bounds) - 396), 36);
    XuanwuDragArea *area = [[XuanwuDragArea alloc] initWithFrame:frame];
    area.autoresizingMask = NSViewWidthSizable | (content.isFlipped ? NSViewMaxYMargin : NSViewMinYMargin);
    [content addSubview:area];
    [area release];
}
