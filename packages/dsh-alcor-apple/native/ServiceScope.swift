import Foundation
import EventKit

// LaunchServices does not reliably inherit the caller's environment. Only the
// worker supplies these process arguments; request JSON cannot choose a policy.
struct ServiceScope {
    static let reserved = "🧪 Alcor Dev"
    let path: String?
    let kind: String
    let mode: String
    let id: String
    let source: String
    let boundTitle: String
    let automatic: Bool

    init(_ op: String) {
        kind = op.hasPrefix("reminder") ? "reminders" : "calendar"
        let args = CommandLine.arguments
        if let index = args.firstIndex(of: "--dev-policy") {
            path = args.indices.contains(index + 1) ? args[index+1] : ""
        } else if Bundle.main.bundleIdentifier == "com.starpickerr.alcor.calendarbridge.dev"
                    || Bundle.main.bundleURL.pathComponents.contains("DSH-Dev")
                    || ProcessInfo.processInfo.environment["ALCOR_DEV"] != nil {
            path = ""
        } else { path = nil }
        let policy = path.flatMap { try? Data(contentsOf: URL(fileURLWithPath:$0)) }
            .flatMap { try? JSONSerialization.jsonObject(with:$0) as? [String:Any] } ?? [:]
        mode = path == nil ? "daily" : (policy[kind] as? String ?? "mock")
        id = policy[kind+"Id"] as? String ?? ""
        source = policy[kind+"Source"] as? String ?? ""
        boundTitle = policy[kind+"Title"] as? String ?? ""
        automatic = policy["auto"] as? Bool == true
    }

    func check(_ op: String) throws {
        if path == nil { return }
        guard mode == "read" || (mode == "scope" && !id.isEmpty && !source.isEmpty) else {
            throw BridgeFailure("Dev 模拟模式不访问 EventKit。")
        }
        if CommandLine.arguments.contains("--automatic") || op.hasSuffix("watch") {
            guard automatic && mode == "scope" else { throw BridgeFailure("Dev 已阻止后台同步。") }
        }
        if ["status","reminder_status","request_access","reminder_request_access","calendars","reminder_lists",
            "events","reminders","lookup","reminder_lookup","lookup_identity","watch","reminder_watch"].contains(op) { return }
        guard mode == "scope" && ["upsert","delete","reminder_upsert","reminder_delete","reminder_complete"].contains(op)
            else { throw BridgeFailure("Dev 只读或不允许更改清单。") }
    }

    func allows(_ list: EKCalendar) -> Bool {
        if path == nil { return list.title != Self.reserved }
        if mode == "read" { return true }
        return mode == "scope" && list.title == (boundTitle.isEmpty ? Self.reserved : boundTitle) && list.calendarIdentifier == id
            && list.source?.sourceIdentifier == source
    }
}

func visibleLists(_ store: EKEventStore, _ entity: EKEntityType) -> [EKCalendar] {
    let scope = ServiceScope(entity == .event ? "calendars" : "reminder_lists")
    return store.calendars(for: entity).filter(scope.allows)
}

func verifyAccess(_ request: [String:Any], _ store: EKEventStore, _ entity: EKEntityType, _ actual: EKCalendar? = nil) throws {
    let op = try required(request,"op"), scope = ServiceScope(op)
    try scope.check(op)
    let key = entity == .event ? "calendar_id" : "list_id"
    if ["create_calendar","reminder_list_create","rename","reminder_rename"].contains(op),
        text(request,"title") == ServiceScope.reserved { throw BridgeFailure("Reserved Dev calendar") }
    var requested = request[key+"s"] as? [String] ?? []
    for field in [key, "lookup_"+key] {
        if let value = text(request,field), !value.isEmpty { requested.append(value) }
    }
    let visible = visibleLists(store, entity)
    if scope.mode == "scope" && visible.count != 1 { throw BridgeFailure("Dev 测试来源已变化，请重新绑定。") }
    if let actual, !scope.allows(actual) { throw BridgeFailure("Apple item outside allowed scope") }
    // Daily scans report missing/excluded IDs individually rather than aborting unrelated lists.
    if scope.path == nil && (op == "events" || op == "reminders") { return }
    for id in requested where !visible.contains(where: { $0.calendarIdentifier == id }) {
        throw BridgeFailure("Apple source unavailable or outside allowed scope")
    }
}

func inventory(_ store: EKEventStore, _ entity: EKEntityType) -> [String:Any] {
    let event = entity == .event
    let scope = ServiceScope(event ? "calendars" : "reminder_lists")
    let lists = visibleLists(store, entity)
    let preferred = event ? store.defaultCalendarForNewEvents : store.defaultCalendarForNewReminders()
    let selected = scope.mode == "scope" ? lists.first : preferred.flatMap { scope.allows($0) ? $0 : nil }
    let sources = store.sources.filter { source in
        scope.mode != "scope" || lists.contains { $0.source.sourceIdentifier == source.sourceIdentifier }
    }
    let rows = event ? calendars(store) : reminderLists(store)
    return [event ? "calendars" : "lists": rows,
        "source_ids":sources.map { $0.sourceIdentifier },
        "sources":sources.map { ["id":$0.sourceIdentifier, "title":$0.title,
            "can_create":scope.path == nil && $0.sourceType != .subscribed && $0.sourceType != .birthdays] as [String:Any] },
        "default_id":selected?.calendarIdentifier ?? "", "default_source_id":selected?.source.sourceIdentifier ?? ""]
}
