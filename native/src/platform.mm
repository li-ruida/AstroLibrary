#include "core.hpp"
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
@interface AstroNoRedirect : NSObject <NSURLSessionTaskDelegate>
@end
@implementation AstroNoRedirect
- (void)URLSession:(NSURLSession *)session
                          task:(NSURLSessionTask *)task
    willPerformHTTPRedirection:(NSHTTPURLResponse *)response
                    newRequest:(NSURLRequest *)request
             completionHandler:(void (^)(NSURLRequest *))completionHandler {
    completionHandler(nil);
}
@end
namespace astro {
static NSString *ns(const std::string &s) {
    return [[NSString alloc] initWithBytes:s.data() length:s.size() encoding:NSUTF8StringEncoding];
}
void platformTrash(const fs::path &path) {
    @autoreleasepool {
        NSError *error = nil;
        BOOL ok = [[NSFileManager defaultManager] trashItemAtURL:[NSURL fileURLWithPath:ns(path.string())]
                                                resultingItemURL:nil
                                                           error:&error];
        require(ok, error ? std::string(error.localizedDescription.UTF8String) : "移到废纸篓失败");
    }
}
void platformBrowse(const std::string &url) {
    @autoreleasepool {
        require([[NSWorkspace sharedWorkspace] openURL:[NSURL URLWithString:ns(url)]], "无法打开浏览器");
    }
}
void platformOpen(const fs::path &path) {
    @autoreleasepool {
        require([[NSWorkspace sharedWorkspace] openURL:[NSURL fileURLWithPath:ns(path.string())]],
                "无法在访达中打开目录");
    }
}
std::string platformChooseDirectory() {
    @autoreleasepool {
        NSTask *task = [NSTask new];
        task.executableURL = [NSURL fileURLWithPath:@"/usr/bin/osascript"];
        task.arguments = @[ @"-e", @"POSIX path of (choose folder with prompt \"选择 AstroLibrary 目录\")" ];
        NSPipe *pipe = [NSPipe pipe];
        task.standardOutput = pipe;
        task.standardError = [NSFileHandle fileHandleWithNullDevice];
        NSError *error = nil;
        require([task launchAndReturnError:&error], "无法启动目录选择器");
        NSData *data = [pipe.fileHandleForReading readDataToEndOfFile];
        [task waitUntilExit];
        require(task.terminationStatus == 0, "已取消目录选择");
        NSString *result = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        require(result != nil, "目录路径无效");
        return trim(result.UTF8String);
    }
}
J platformHTTPS(const std::string &method, const std::string &url, const J &headers, const Bytes &body) {
    @autoreleasepool {
        NSURL *u = [NSURL URLWithString:ns(url)];
        require(u && [u.scheme isEqualToString:@"https"], "仅允许 HTTPS 请求");
        NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:u];
        req.HTTPMethod = ns(method);
        req.timeoutInterval = 30;
        for (auto it = headers.begin(); it != headers.end(); ++it)
            [req setValue:ns(it.value().get<std::string>()) forHTTPHeaderField:ns(it.key())];
        if (!body.empty())
            req.HTTPBody = [NSData dataWithBytes:body.data() length:body.size()];
        NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        config.timeoutIntervalForRequest = 30;
        config.timeoutIntervalForResource = 35;
        config.HTTPCookieStorage = nil;
        config.URLCache = nil;
        AstroNoRedirect *delegate = [AstroNoRedirect new];
        NSURLSession *session = [NSURLSession sessionWithConfiguration:config
                                                              delegate:delegate
                                                         delegateQueue:nil];
        dispatch_semaphore_t done = dispatch_semaphore_create(0);
        __block NSData *result = nil;
        __block NSHTTPURLResponse *response = nil;
        __block NSError *failure = nil;
        NSURLSessionDataTask *task =
            [session dataTaskWithRequest:req
                       completionHandler:^(NSData *data, NSURLResponse *r, NSError *error) {
                         result = data;
                         response = (NSHTTPURLResponse *)r;
                         failure = error;
                         dispatch_semaphore_signal(done);
                       }];
        [task resume];
        bool timedOut =
            dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 40 * NSEC_PER_SEC)) != 0;
        if (timedOut)
            [task cancel];
        [session finishTasksAndInvalidate];
        require(!timedOut, "R2 请求超时");
        require(!failure, failure ? std::string(failure.localizedDescription.UTF8String) : "R2 请求失败");
        J h = J::object();
        for (NSString *key in response.allHeaderFields) {
            id value = response.allHeaderFields[key];
            h[lower(key.UTF8String)] = [[value description] UTF8String];
        }
        std::string data = result ? Bytes((const char *)result.bytes, result.length) : "";
        return {{"status", response.statusCode}, {"headers", h}, {"body", data}};
    }
}
} // namespace astro
