// Life's lock-screen mechanism `LifeUnlock:allow` (plan/2026-12-21-your-host-and-your-data.md, Part 4). It runs after
// Apple's password rule in `system.login.screensaver`, so a crash or hang here can never block his password. It allows
// only a grant his phone's Secure Enclave key signed over this Mac's fresh challenge, for his own session; it reads only
// root-owned files, never the network, never waits, and any doubt denies.
#import <Foundation/Foundation.h>
#import <Security/AuthorizationPlugin.h>
#import <Security/Security.h>
#import <SystemConfiguration/SystemConfiguration.h>
#import <os/log.h>
#import <sys/stat.h>

#define DIR "/var/db/LifeUnlock"
/** How long a challenge stands, by this Mac's clock (the phone's clock never counts). */
#define CHALLENGE_SECONDS 120

static os_log_t L;
typedef struct { const AuthorizationCallbacks *cb; } Plugin;
typedef struct { Plugin *p; AuthorizationEngineRef e; } Mech;

/** A root-owned regular file nobody else can write, at most `max` bytes; its change time in `changed`. */
static NSData *rootFile(const char *path, size_t max, time_t *changed) {
  struct stat st;
  if (lstat(path, &st) != 0 || !S_ISREG(st.st_mode) || st.st_uid != 0 || (st.st_mode & 022) ||
      st.st_size > (off_t)max) {
    return nil;
  }
  if (changed) *changed = st.st_mtimespec.tv_sec;
  return [NSData dataWithContentsOfFile:@(path)];
}

static NSData *hostUUID(void) {
  uuid_t u;
  struct timespec t = {0, 0};
  if (gethostuuid(u, &t) != 0) return nil;
  return [NSData dataWithBytes:u length:16];
}

/** The console session's user: the session being unlocked must be his. */
static BOOL isOwnersSession(void) {
  NSData *stored = rootFile(DIR "/owner.uid", 16, NULL);
  if (!stored) return NO;
  NSString *text = [[NSString alloc] initWithData:stored encoding:NSUTF8StringEncoding];
  uid_t owner = (uid_t)[[text stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] intValue];
  uid_t console = 0;
  CFStringRef name = SCDynamicStoreCopyConsoleUser(NULL, &console, NULL);
  if (name) CFRelease(name);
  return name != NULL && owner != 0 && console == owner;
}

// grant = DER ECDSA-SHA256 signature over "life-unlock/2" || host uuid (16) || challenge (32).
static BOOL grantIsGood(void) {
  time_t challenged = 0;
  NSData *pub = rootFile(DIR "/trusted.pub", 65, NULL), *challenge = rootFile(DIR "/challenge", 32, &challenged),
         *sig = rootFile(DIR "/grant", 128, NULL), *host = hostUUID();
  if (pub.length != 65 || challenge.length != 32 || sig.length < 8 || !host) {
    os_log(L, "deny: missing or unsafe file");
    return NO;
  }
  time_t now = time(NULL);
  if (challenged > now || now - challenged > CHALLENGE_SECONDS) {
    os_log(L, "deny: challenge too old");
    return NO;
  }
  if (!isOwnersSession()) {
    os_log(L, "deny: not the owner's session");
    return NO;
  }
  // One use: the challenge goes before the answer, whatever the signature says.
  if (unlink(DIR "/challenge") != 0) {
    os_log(L, "deny: could not consume the challenge");
    return NO;
  }
  unlink(DIR "/grant");
  NSMutableData *msg = [NSMutableData dataWithBytes:"life-unlock/2" length:13];
  [msg appendData:host];
  [msg appendData:challenge];
  NSDictionary *attrs = @{(id)kSecAttrKeyType: (id)kSecAttrKeyTypeECSECPrimeRandom,
                          (id)kSecAttrKeyClass: (id)kSecAttrKeyClassPublic};
  SecKeyRef key = SecKeyCreateWithData((CFDataRef)pub, (CFDictionaryRef)attrs, NULL);
  if (!key) {
    os_log(L, "deny: bad trusted key");
    return NO;
  }
  BOOL ok = SecKeyVerifySignature(key, kSecKeyAlgorithmECDSASignatureMessageX962SHA256, (CFDataRef)msg,
                                  (CFDataRef)sig, NULL);
  CFRelease(key);
  os_log(L, "%{public}s", ok ? "allow: signed grant" : "deny: bad signature");
  return ok;
}

static OSStatus MechanismInvoke(AuthorizationMechanismRef m) {
  Mech *x = m;
  BOOL ok = NO;
  @autoreleasepool { ok = grantIsGood(); }
  return x->p->cb->SetResult(x->e, ok ? kAuthorizationResultAllow : kAuthorizationResultDeny);
}
static OSStatus MechanismCreate(AuthorizationPluginRef p, AuthorizationEngineRef e, AuthorizationMechanismId id,
                                AuthorizationMechanismRef *out) {
  (void)id;
  Mech *x = calloc(1, sizeof *x);
  if (!x) return errAuthorizationInternal;
  x->p = p;
  x->e = e;
  *out = x;
  return errAuthorizationSuccess;
}
static OSStatus MechanismDeactivate(AuthorizationMechanismRef m) {
  Mech *x = m;
  return x->p->cb->DidDeactivate(x->e);
}
static OSStatus MechanismDestroy(AuthorizationMechanismRef m) {
  free(m);
  return errAuthorizationSuccess;
}
static OSStatus PluginDestroy(AuthorizationPluginRef p) {
  free(p);
  return errAuthorizationSuccess;
}
static AuthorizationPluginInterface Interface = {kAuthorizationPluginInterfaceVersion, PluginDestroy, MechanismCreate,
                                                 MechanismInvoke, MechanismDeactivate, MechanismDestroy};

OSStatus AuthorizationPluginCreate(const AuthorizationCallbacks *cb, AuthorizationPluginRef *out,
                                   const AuthorizationPluginInterface **iface) {
  L = os_log_create("app.life.unlock", "plugin");
  Plugin *p = calloc(1, sizeof *p);
  if (!p) return errAuthorizationInternal;
  p->cb = cb;
  *out = p;
  *iface = &Interface;
  return errAuthorizationSuccess;
}
