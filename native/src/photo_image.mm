#include "core.hpp"
#import <Foundation/Foundation.h>
#import <ImageIO/ImageIO.h>

namespace astro {
J photoProperties(const fs::path &path) {
    @autoreleasepool {
        NSDictionary *options = @{ (id)kCGImageSourceShouldCache : @NO };
        NSURL *url = [NSURL fileURLWithFileSystemRepresentation:path.c_str() isDirectory:NO relativeToURL:nil];
        CGImageSourceRef input = CGImageSourceCreateWithURL((__bridge CFURLRef)url,
                                                            (__bridge CFDictionaryRef)options);
        J fields = J::object();
        if (!input)
            return fields;
        NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(
            input, 0, (__bridge CFDictionaryRef)options));
        CFRelease(input);
        NSDictionary *exif = properties[(id)kCGImagePropertyExifDictionary];
        NSDictionary *tiff = properties[(id)kCGImagePropertyTIFFDictionary];
        auto copyText = [&](const char *name, id value) {
            if ([value isKindOfClass:[NSString class]] && [value length] <= 256)
                fields[name] = std::string([value UTF8String]);
        };
        copyText("original", exif[(id)kCGImagePropertyExifDateTimeOriginal]);
        copyText("offset", exif[(id)kCGImagePropertyExifOffsetTimeOriginal]);
        copyText("fraction", exif[(id)kCGImagePropertyExifSubsecTimeOriginal]);
        copyText("model", tiff[(id)kCGImagePropertyTIFFModel]);
        NSNumber *exposure = exif[(id)kCGImagePropertyExifExposureTime];
        if ([exposure isKindOfClass:[NSNumber class]] && std::isfinite(exposure.doubleValue) &&
            exposure.doubleValue > 0)
            fields["exposure"] = std::string(exposure.stringValue.UTF8String);
        return fields;
    }
}

Bytes platformJPEG(const fs::path &source, int maxPixelSize) {
    @autoreleasepool {
        CGImageSourceRef input = CGImageSourceCreateWithURL(
            (__bridge CFURLRef)[NSURL fileURLWithFileSystemRepresentation:source.c_str() isDirectory:NO relativeToURL:nil], nullptr);
        require(input != nullptr, "无法读取预览图");
        NSDictionary *options = @{
            (id)kCGImageSourceCreateThumbnailFromImageAlways : @YES,
            (id)kCGImageSourceCreateThumbnailWithTransform : @YES,
            (id)kCGImageSourceThumbnailMaxPixelSize : @(maxPixelSize)
        };
        CGImageRef thumbnail =
            CGImageSourceCreateThumbnailAtIndex(input, 0, (__bridge CFDictionaryRef)options);
        CFRelease(input);
        require(thumbnail != nullptr, "无法生成 JPEG 缩略图");
        CGColorSpaceRef color = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGContextRef context =
            CGBitmapContextCreate(nullptr, CGImageGetWidth(thumbnail), CGImageGetHeight(thumbnail), 8, 0,
                                  color, kCGImageAlphaNoneSkipLast);
        CGColorSpaceRelease(color);
        if (!context) {
            CGImageRelease(thumbnail);
            throw std::runtime_error("无法创建缩略图缓冲区");
        }
        CGContextDrawImage(context, CGRectMake(0, 0, CGImageGetWidth(thumbnail), CGImageGetHeight(thumbnail)),
                           thumbnail);
        CGImageRef image = CGBitmapContextCreateImage(context);
        CGContextRelease(context);
        CGImageRelease(thumbnail);
        require(image != nullptr, "无法创建预览图");
        NSMutableData *out = [NSMutableData data];
        CGImageDestinationRef dest = CGImageDestinationCreateWithData((__bridge CFMutableDataRef)out,
                                                                      CFSTR("public.jpeg"), 1, nullptr);
        if (!dest) {
            CGImageRelease(image);
            throw std::runtime_error("无法创建 JPEG 编码器");
        }
        CGImageDestinationAddImage(
            dest, image,
            (__bridge CFDictionaryRef)
                @{(id)kCGImageDestinationLossyCompressionQuality : @0.82});
        bool ok = CGImageDestinationFinalize(dest);
        CFRelease(dest);
        CGImageRelease(image);
        require(ok, "JPEG 编码失败");
        Bytes data((const char *)out.bytes, out.length), clean = data.substr(0, 2);
        size_t pos = 2;
        while (pos < data.size()) {
            size_t start = pos;
            require((unsigned char)data[pos] == 255, "JPEG 无效");
            while (pos < data.size() && (unsigned char)data[pos] == 255)
                pos++;
            require(pos < data.size(), "JPEG 不完整");
            unsigned char marker = data[pos++];
            if (marker == 0xda || marker == 0xd9) {
                clean += data.substr(start);
                return clean;
            }
            if (marker == 1 || (marker >= 0xd0 && marker <= 0xd7)) {
                clean += data.substr(start, pos - start);
                continue;
            }
            require(pos + 2 <= data.size(), "JPEG 段长度缺失");
            size_t n = (unsigned char)data[pos] * 256 + (unsigned char)data[pos + 1];
            require(n >= 2 && pos + n <= data.size(), "JPEG 段长度无效");
            if (!((marker >= 0xe1 && marker <= 0xed) || marker == 0xef || marker == 0xfe))
                clean += data.substr(start, pos + n - start);
            pos += n;
        }
        throw std::runtime_error("JPEG 缺少像素数据");
    }
}
} // namespace astro
