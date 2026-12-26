#import "LifeReminderKit.h"
#import <dlfcn.h>

// Minimal ReminderKit bridge for the six private Reminders operations EventKit does not expose:
// recently_deleted, restore_reminder, assign_section, set_urgent, add_url_attachments, add_subtasks.
// Loaded dynamically via dlopen so Life never links private frameworks at build time.

@protocol LifeREMObjectID <NSObject>
+ (nullable id)objectIDWithURL:(NSURL *)url;
- (nullable NSUUID *)uuid;
- (nullable NSString *)entityName;
- (nullable NSURL *)urlRepresentation;
@end

@protocol LifeREMInvocation <NSObject>
- (nullable id)initWithFetchResultTokenToDiffAgainst:(nullable id)token;
- (nullable NSData *)resultData;
@end

@protocol LifeREMStore <NSObject>
- (nullable id)resultFromPerformingSwiftInvocation:(id)invocation
                                    parametersData:(NSData *)data
                                          storages:(nullable id)storages
                                             error:(NSError **)error;
- (nullable NSArray *)fetchAccountsWithError:(NSError **)error;
- (nullable id)fetchReminderIncludingMarkedForDeleteWithObjectID:(id)objectID error:(NSError **)error;
- (nullable id)fetchReminderWithObjectID:(id)objectID error:(NSError **)error;
- (nullable id)fetchListWithObjectID:(id)objectID error:(NSError **)error;
- (nullable id)fetchListSectionWithObjectID:(id)objectID error:(NSError **)error;
@end

@protocol LifeREMSaveRequest <NSObject>
- (nullable instancetype)initWithStore:(id)store;
- (nullable id)updateReminder:(id)reminder;
- (nullable id)updateList:(id)list;
- (nullable id)addReminderWithTitle:(NSString *)title toReminderSubtaskContextChangeItem:(id)context;
- (BOOL)saveSynchronouslyWithError:(NSError **)error;
@end

@protocol LifeREMAccount <NSObject>
- (nullable id)capabilities;
- (nullable id)remObjectID;
- (BOOL)supportsRecentlyDeletedList;
@end

@protocol LifeREMList <NSObject>
- (nullable id)account;
- (nullable NSOrderedSet *)reminderIDsOrdering;
@end

@protocol LifeREMListChangeItem <NSObject>
- (nullable id)sectionsContextChangeItem;
- (void)undeleteRemindersWithoutUndoWithIDs:(NSArray *)ids;
@end

@protocol LifeREMSectionsContext <NSObject>
- (void)setUnsavedMembershipsOfRemindersInSections:(id)memberships;
@end

@protocol LifeREMMembership <NSObject>
- (nullable instancetype)initWithMemberIdentifier:(NSUUID *)memberIdentifier
                                  groupIdentifier:(nullable NSUUID *)groupIdentifier
                                       isObsolete:(BOOL)isObsolete
                                       modifiedOn:(NSDate *)modifiedOn;
@end

@protocol LifeREMMemberships <NSObject>
- (nullable instancetype)initWithMemberships:(NSArray *)memberships;
@end

@protocol LifeREMReminder <NSObject>
- (nullable id)remObjectID;
- (nullable id)list;
- (nullable id)subtaskContext;
@end

@protocol LifeREMReminderChangeItem <NSObject>
- (nullable id)remObjectID;
- (void)setListID:(id)listID;
- (nullable id)attachmentContext;
- (nullable id)subtaskContext;
- (nullable id)urgentAlarmContext;
@end

@protocol LifeREMSubtaskContext <NSObject>
- (nullable NSArray *)fetchRemindersWithError:(NSError **)error;
- (void)insertReminderChangeItem:(id)changeItem afterReminderChangeItem:(id)siblingChangeItem;
@end

@protocol LifeREMAttachmentContext <NSObject>
- (void)addURLAttachmentWithURL:(NSURL *)url;
@end

@protocol LifeREMUrgentContext <NSObject>
- (void)setIsUrgentStateEnabledForCurrentUser:(BOOL)enabled;
@end

static NSData *encodeJSON(NSDictionary *dict) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:dict options:NSJSONWritingSortedKeys error:nil];
    return data ?: [@"{\"status\":\"error\",\"message\":\"encode failed\"}" dataUsingEncoding:NSUTF8StringEncoding];
}

static NSData *errorJSON(NSString *message) {
    return encodeJSON(@{@"status": @"error", @"message": message ?: @"ReminderKit error"});
}

static BOOL ensureReminderKitLoaded(void) {
    static BOOL loaded = NO;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        loaded = dlopen("/System/Library/PrivateFrameworks/ReminderKit.framework/ReminderKit", RTLD_NOW) != NULL;
    });
    return loaded;
}

static NSURL *reminderURL(NSString *uuid) {
    return [NSURL URLWithString:[NSString stringWithFormat:@"x-apple-reminderkit://REMCDReminder/%@", uuid]];
}

static NSURL *listURL(NSString *uuid) {
    return [NSURL URLWithString:[NSString stringWithFormat:@"x-apple-reminderkit://REMCDList/%@", uuid]];
}

static NSURL *sectionURL(NSString *uuid) {
    return [NSURL URLWithString:[NSString stringWithFormat:@"x-apple-reminderkit://REMCDListSection/%@", uuid]];
}

static NSString *objectUUIDString(id objectID) {
    if (!objectID || ![objectID respondsToSelector:@selector(uuid)]) return @"";
    NSUUID *uuid = [objectID uuid];
    return uuid ? [uuid UUIDString] : @"";
}

static NSArray *recentlyDeletedForAccount(id store, id account, NSString **errOut) {
    dlopen("/System/Library/PrivateFrameworks/ReminderKitInternal.framework/ReminderKitInternal", RTLD_NOW);
    Class invocationClass = NSClassFromString(@"REMRemindersListDataView_RecentlyDeletedInvocation");
    if (!invocationClass
        || ![invocationClass instancesRespondToSelector:@selector(initWithFetchResultTokenToDiffAgainst:)]
        || ![store respondsToSelector:@selector(resultFromPerformingSwiftInvocation:parametersData:storages:error:)]) {
        *errOut = @"Recently Deleted is unavailable on this macOS version";
        return nil;
    }
    id accountID = [account remObjectID];
    NSDictionary *params = @{
        @"accountID": @{
            @"uuid": [[accountID uuid] UUIDString] ?: @"",
            @"entityName": [accountID entityName] ?: @"",
        },
        @"deletedAfterDate": [NSDate dateWithTimeIntervalSinceNow:-30 * 24 * 60 * 60],
        @"remindersPrefetch": @{@"base": @"none"},
        @"countCompleted": @YES,
    };
    NSError *error = nil;
    NSData *data = [NSPropertyListSerialization dataWithPropertyList:params
                                                              format:NSPropertyListBinaryFormat_v1_0
                                                             options:0
                                                               error:&error];
    if (!data) {
        *errOut = error.localizedDescription ?: @"Could not encode Recently Deleted request";
        return nil;
    }
    id invocation = [[invocationClass alloc] initWithFetchResultTokenToDiffAgainst:nil];
    id result = [store resultFromPerformingSwiftInvocation:invocation parametersData:data storages:nil error:&error];
    if (!result || ![result respondsToSelector:@selector(resultData)]) {
        *errOut = error.localizedDescription ?: @"Recently Deleted query failed";
        return nil;
    }
    id decoded = [NSPropertyListSerialization propertyListWithData:[result resultData]
                                                           options:NSPropertyListImmutable
                                                            format:nil
                                                             error:&error];
    id model = [decoded isKindOfClass:[NSDictionary class]] ? decoded[@"model"] : nil;
    id reminders = [model isKindOfClass:[NSDictionary class]] ? model[@"reminders"] : nil;
    if (![reminders isKindOfClass:[NSArray class]]) {
        *errOut = @"Unexpected Recently Deleted response";
        return nil;
    }
    return reminders;
}

static NSArray *sanitizeRecentlyDeleted(NSArray *items) {
    NSMutableArray *out = [NSMutableArray arrayWithCapacity:items.count];
    for (id item in items) {
        if (![item isKindOfClass:[NSDictionary class]]) continue;
        id oid = item[@"objectID"];
        NSString *uuid = [oid isKindOfClass:[NSDictionary class]] ? oid[@"uuid"] : nil;
        if (![uuid isKindOfClass:[NSString class]] || uuid.length == 0) continue;
        id rawSubs = item[@"subtasks"];
        NSArray *subs = [rawSubs isKindOfClass:[NSArray class]] ? sanitizeRecentlyDeleted(rawSubs) : @[];
        [out addObject:@{
            @"objectID": @{@"uuid": uuid},
            @"subtasks": subs,
        }];
    }
    return out;
}

static NSDictionary<NSString *, id> *subtasksByUUID(id reminder) {
    if (![reminder respondsToSelector:@selector(subtaskContext)]) return nil;
    id context = [reminder subtaskContext];
    if (![context respondsToSelector:@selector(fetchRemindersWithError:)]) return nil;
    NSError *error = nil;
    NSArray *subtasks = [context fetchRemindersWithError:&error];
    if (!subtasks) return nil;
    NSMutableDictionary *result = [NSMutableDictionary dictionaryWithCapacity:subtasks.count];
    for (id sub in subtasks) {
        NSString *uuid = objectUUIDString([sub remObjectID]);
        if (uuid.length) result[uuid.uppercaseString] = sub;
    }
    return result;
}

static id lastSubtaskInDisplayOrder(id reminder, NSDictionary<NSString *, id> *subtasks) {
    if (subtasks.count == 0) return nil;
    id list = [reminder list];
    if (![list respondsToSelector:@selector(reminderIDsOrdering)]) return nil;
    NSOrderedSet *ordering = [list reminderIDsOrdering];
    for (id candidate in [[ordering array] reverseObjectEnumerator]) {
        id sub = subtasks[objectUUIDString(candidate).uppercaseString];
        if (sub) return sub;
    }
    return nil;
}

NSData *LifeReminderKitRun(NSData *jsonInput) {
    @autoreleasepool {
        if (!ensureReminderKitLoaded()) {
            return errorJSON(@"ReminderKit framework unavailable");
        }
        Class REMStoreClass = NSClassFromString(@"REMStore");
        Class REMSaveRequestClass = NSClassFromString(@"REMSaveRequest");
        Class REMObjectIDClass = NSClassFromString(@"REMObjectID");
        if (!REMStoreClass || !REMSaveRequestClass || !REMObjectIDClass) {
            return errorJSON(@"ReminderKit classes unavailable on this macOS version");
        }

        NSError *error = nil;
        id parsed = [NSJSONSerialization JSONObjectWithData:jsonInput options:0 error:&error];
        if (![parsed isKindOfClass:[NSDictionary class]]) {
            return errorJSON(error.localizedDescription ?: @"Invalid JSON");
        }
        NSDictionary *cmd = (NSDictionary *)parsed;
        NSString *action = [cmd[@"action"] isKindOfClass:[NSString class]] ? cmd[@"action"] : @"";

        @try {
            id store = [REMStoreClass new];

            if ([action isEqualToString:@"recently_deleted"]) {
                NSArray *accounts = [store fetchAccountsWithError:&error];
                if (!accounts) return errorJSON(error.localizedDescription ?: @"Could not fetch Reminders accounts");
                NSMutableArray *items = [NSMutableArray array];
                BOOL queried = NO;
                for (id account in accounts) {
                    id caps = [account capabilities];
                    if ([caps respondsToSelector:@selector(supportsRecentlyDeletedList)] && [caps supportsRecentlyDeletedList]) {
                        NSString *err = nil;
                        NSArray *found = recentlyDeletedForAccount(store, account, &err);
                        if (!found) return errorJSON(err);
                        [items addObjectsFromArray:found];
                        queried = YES;
                    }
                }
                if (!queried) return errorJSON(@"No account supports Recently Deleted on this Mac");
                return encodeJSON(@{@"status": @"ok", @"reminders": sanitizeRecentlyDeleted(items)});
            }

            if ([action isEqualToString:@"restore_reminder"]) {
                NSString *reminderID = [cmd[@"reminderId"] isKindOfClass:[NSString class]] ? cmd[@"reminderId"] : @"";
                NSString *listID = [cmd[@"listId"] isKindOfClass:[NSString class]] ? cmd[@"listId"] : @"";
                if (![[NSUUID alloc] initWithUUIDString:reminderID] || ![[NSUUID alloc] initWithUUIDString:listID]) {
                    return errorJSON(@"Valid reminderId and listId are required");
                }
                id targetID = [REMObjectIDClass objectIDWithURL:listURL(listID)];
                id list = [store fetchListWithObjectID:targetID error:&error];
                if (!list) return errorJSON(error.localizedDescription ?: @"Destination list not found");
                id account = [list account];
                id caps = [account capabilities];
                if (![caps respondsToSelector:@selector(supportsRecentlyDeletedList)] || ![caps supportsRecentlyDeletedList]) {
                    return errorJSON(@"This account does not support Recently Deleted");
                }
                NSString *err = nil;
                NSArray *deleted = recentlyDeletedForAccount(store, account, &err);
                if (!deleted) return errorJSON(err);
                NSDictionary *deletedRoot = nil;
                for (id item in deleted) {
                    if (![item isKindOfClass:[NSDictionary class]]) continue;
                    id oid = item[@"objectID"];
                    NSString *uuid = [oid isKindOfClass:[NSDictionary class]] ? oid[@"uuid"] : nil;
                    if ([uuid isKindOfClass:[NSString class]] && [uuid caseInsensitiveCompare:reminderID] == NSOrderedSame) {
                        deletedRoot = item;
                        break;
                    }
                }
                if (!deletedRoot) {
                    return errorJSON(@"Reminder is not a recoverable top-level item in this account");
                }
                id objectID = [REMObjectIDClass objectIDWithURL:reminderURL(reminderID)];
                if (![store respondsToSelector:@selector(fetchReminderIncludingMarkedForDeleteWithObjectID:error:)]) {
                    return errorJSON(@"Deleted reminder fetch is unavailable on this macOS version");
                }
                id reminder = [store fetchReminderIncludingMarkedForDeleteWithObjectID:objectID error:&error];
                if (!reminder) return errorJSON(error.localizedDescription ?: @"Deleted reminder is no longer available");
                id save = [[REMSaveRequestClass alloc] initWithStore:store];
                id listChange = [save updateList:list];
                if (![listChange respondsToSelector:@selector(undeleteRemindersWithoutUndoWithIDs:)]) {
                    return errorJSON(@"Reminder recovery is unavailable on this macOS version");
                }
                [listChange undeleteRemindersWithoutUndoWithIDs:@[objectID]];
                NSMutableArray *pending = [NSMutableArray arrayWithArray:deletedRoot[@"subtasks"] ?: @[]];
                while (pending.count) {
                    NSDictionary *child = pending.lastObject;
                    [pending removeLastObject];
                    NSString *childUUID = [child[@"objectID"] isKindOfClass:[NSDictionary class]] ? child[@"objectID"][@"uuid"] : nil;
                    if (![childUUID isKindOfClass:[NSString class]]) continue;
                    id childID = [REMObjectIDClass objectIDWithURL:reminderURL(childUUID)];
                    id childReminder = [store fetchReminderIncludingMarkedForDeleteWithObjectID:childID error:&error];
                    if (!childReminder) return errorJSON(error.localizedDescription ?: @"Deleted subtask is no longer available");
                    id childChange = [save updateReminder:childReminder];
                    if (![childChange respondsToSelector:@selector(setListID:)]) {
                        return errorJSON(@"Subtask recovery into another list is unavailable");
                    }
                    [childChange setListID:targetID];
                    [pending addObjectsFromArray:child[@"subtasks"] ?: @[]];
                }
                if (![save saveSynchronouslyWithError:&error]) {
                    return errorJSON(error.localizedDescription ?: @"Reminder recovery failed");
                }
                return encodeJSON(@{@"status": @"ok"});
            }

            // Remaining private mutations all target an existing reminder UUID.
            NSString *reminderID = [cmd[@"id"] isKindOfClass:[NSString class]] ? cmd[@"id"] : @"";
            if (![[NSUUID alloc] initWithUUIDString:reminderID]) {
                return errorJSON(@"Valid reminder id is required");
            }
            id objectID = [REMObjectIDClass objectIDWithURL:reminderURL(reminderID)];
            id reminder = [store fetchReminderWithObjectID:objectID error:&error];
            if (!reminder) return errorJSON(error.localizedDescription ?: @"Reminder not found");
            id save = [[REMSaveRequestClass alloc] initWithStore:store];
            id change = [save updateReminder:reminder];
            if (!change) return errorJSON(@"Could not create ReminderKit change item");

            NSMutableDictionary *details = [NSMutableDictionary dictionaryWithDictionary:@{
                @"status": @"ok",
                @"id": reminderID,
            }];

            if ([action isEqualToString:@"assign_section"]) {
                NSString *sectionID = [cmd[@"sectionId"] isKindOfClass:[NSString class]] ? cmd[@"sectionId"] : @"";
                if (![[NSUUID alloc] initWithUUIDString:sectionID]) return errorJSON(@"Valid sectionId is required");
                Class REMMembershipClass = NSClassFromString(@"REMMembership");
                Class REMMembershipsClass = NSClassFromString(@"REMMemberships");
                if (!REMMembershipClass || !REMMembershipsClass) {
                    return errorJSON(@"ReminderKit membership classes unavailable");
                }
                id sectionObjectID = [REMObjectIDClass objectIDWithURL:sectionURL(sectionID)];
                id section = [store fetchListSectionWithObjectID:sectionObjectID error:&error];
                if (!section) return errorJSON(error.localizedDescription ?: @"Section not found");
                id list = [reminder list];
                if (!list) return errorJSON(@"Reminder has no parent list");
                id listChange = [save updateList:list];
                id sectionContext = [listChange sectionsContextChangeItem];
                if (!sectionContext || ![sectionContext respondsToSelector:@selector(setUnsavedMembershipsOfRemindersInSections:)]) {
                    return errorJSON(@"ReminderKit section context unavailable");
                }
                id membership = [[REMMembershipClass alloc] initWithMemberIdentifier:[objectID uuid]
                                                                     groupIdentifier:[sectionObjectID uuid]
                                                                          isObsolete:NO
                                                                          modifiedOn:[NSDate date]];
                id memberships = [[REMMembershipsClass alloc] initWithMemberships:@[membership]];
                [sectionContext setUnsavedMembershipsOfRemindersInSections:memberships];
            } else if ([action isEqualToString:@"set_urgent"]) {
                id urgentContext = [change urgentAlarmContext];
                if (!urgentContext || ![urgentContext respondsToSelector:@selector(setIsUrgentStateEnabledForCurrentUser:)]) {
                    return errorJSON(@"ReminderKit urgent context unavailable");
                }
                [urgentContext setIsUrgentStateEnabledForCurrentUser:[cmd[@"urgent"] boolValue]];
            } else if ([action isEqualToString:@"add_url_attachments"]) {
                NSArray *urls = [cmd[@"urls"] isKindOfClass:[NSArray class]] ? cmd[@"urls"] : @[];
                if (urls.count == 0) return errorJSON(@"At least one URL is required");
                id attachmentContext = [change attachmentContext];
                if (!attachmentContext || ![attachmentContext respondsToSelector:@selector(addURLAttachmentWithURL:)]) {
                    return errorJSON(@"ReminderKit attachment context unavailable");
                }
                for (id raw in urls) {
                    if (![raw isKindOfClass:[NSString class]]) return errorJSON(@"URL must be a string");
                    NSURL *url = [NSURL URLWithString:(NSString *)raw];
                    if (!url || (![url.scheme isEqualToString:@"http"] && ![url.scheme isEqualToString:@"https"])) {
                        return errorJSON([NSString stringWithFormat:@"Invalid URL: %@", raw]);
                    }
                    [attachmentContext addURLAttachmentWithURL:url];
                }
            } else if ([action isEqualToString:@"add_subtasks"]) {
                NSArray *specs = [cmd[@"subtasks"] isKindOfClass:[NSArray class]] ? cmd[@"subtasks"] : @[];
                if (specs.count == 0) return errorJSON(@"At least one subtask is required");
                id subtaskContext = [change subtaskContext];
                if (!subtaskContext) return errorJSON(@"ReminderKit subtask context unavailable");
                BOOL canOrder = [subtaskContext respondsToSelector:@selector(insertReminderChangeItem:afterReminderChangeItem:)];
                id previous = nil;
                if (canOrder) {
                    NSDictionary<NSString *, id> *existing = subtasksByUUID(reminder);
                    if (existing.count > 0) {
                        id last = lastSubtaskInDisplayOrder(reminder, existing);
                        if (last) previous = [save updateReminder:last];
                    }
                }
                NSMutableArray *created = [NSMutableArray array];
                for (id spec in specs) {
                    if (![spec isKindOfClass:[NSDictionary class]]) return errorJSON(@"Invalid subtask entry");
                    NSString *title = [spec[@"title"] isKindOfClass:[NSString class]] ? spec[@"title"] : @"";
                    if (title.length == 0) return errorJSON(@"Subtask title is required");
                    id sub = [save addReminderWithTitle:title toReminderSubtaskContextChangeItem:subtaskContext];
                    if (!sub) return errorJSON([NSString stringWithFormat:@"Could not create subtask: %@", title]);
                    if (previous && canOrder) {
                        [subtaskContext insertReminderChangeItem:sub afterReminderChangeItem:previous];
                    }
                    previous = sub;
                    NSString *subUUID = objectUUIDString([sub remObjectID]);
                    [created addObject:@{@"id": subUUID ?: @"", @"title": title}];
                }
                details[@"subtasks"] = created;
            } else {
                return errorJSON([NSString stringWithFormat:@"Unknown private action: %@", action]);
            }

            if (![save saveSynchronouslyWithError:&error]) {
                return errorJSON(error.localizedDescription ?: @"ReminderKit save failed");
            }
            return encodeJSON(details);
        } @catch (NSException *exception) {
            return errorJSON([NSString stringWithFormat:@"ReminderKit exception: %@: %@", exception.name, exception.reason ?: @""]);
        }
    }
}
