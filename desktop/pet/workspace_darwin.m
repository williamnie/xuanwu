#import <AppKit/AppKit.h>

@interface XuanwuDragArea : NSView
@end
@implementation XuanwuDragArea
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
