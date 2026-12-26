#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/// Runs one ReminderKit private action described by JSON (`action`, `id`, ...),
/// returning a JSON response dictionary (either `{"status":"ok", ...}` or `{"status":"error","message":"..."}`).
NSData *LifeReminderKitRun(NSData *jsonInput);

NS_ASSUME_NONNULL_END
