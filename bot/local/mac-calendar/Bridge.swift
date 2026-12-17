import Darwin
import EventKit
import Foundation

private struct Request: Decodable {
    let command: String
    let calendarId: String?
    let key: String?
    let title: String?
    let date: String?
    let endDate: String?
    let start: String?
    let end: String?
    let from: String?
    let until: String?
    let timeZone: String?
    let limit: Int?
    let reminder: Bool?
    let repeatDays: Int?
    let source: EventItem?
}

private struct CalendarItem: Encodable {
    let id: String
    let title: String
}

private struct EventItem: Codable {
    let id: String
    let version: String?
    let title: String
    let date: String?
    let endDate: String?
    let start: String?
    let end: String?
    let free: Bool
}

private struct Agenda: Encodable {
    let events: [EventItem]
    let limited: Bool
}

private struct CalendarError: LocalizedError {
    let errorDescription: String?

    init(_ text: String) { errorDescription = text }
}

@available(macOS 14.0, *)
@main
private struct Bridge {
    static func main() async {
        do {
            if CommandLine.arguments.dropFirst().first == "--check" {
                try write(["status": "ok"])
                return
            }
            let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
            let store = EKEventStore()
            guard try await store.requestFullAccessToEvents() else {
                throw CalendarError("Разреши доступ к календарям в настройках конфиденциальности macOS.")
            }
            let calendars = store.calendars(for: .event).filter {
                $0.source.sourceType == .local && $0.allowsContentModifications
            }
            if request.command == "calendars" {
                try write(calendars.map { CalendarItem(id: $0.calendarIdentifier, title: $0.title) })
                return
            }
            guard let calendar = calendars.first(where: { $0.calendarIdentifier == request.calendarId }) else {
                throw CalendarError("Выбери календарь «На моём Mac» из списка доступных.")
            }
            guard let zone = request.timeZone.flatMap(TimeZone.init(identifier:)) else {
                throw CalendarError("Некорректный часовой пояс.")
            }
            let iso = ISO8601DateFormatter()
            iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
            let day = DateFormatter()
            day.locale = Locale(identifier: "en_US_POSIX")
            day.calendar = Calendar(identifier: .gregorian)
            day.dateFormat = "yyyy-MM-dd"
            day.timeZone = zone
            switch request.command {
            case "list":
                guard let from = request.from.flatMap(iso.date), let until = request.until.flatMap(iso.date),
                      let limit = request.limit, (1...100).contains(limit), from < until else {
                    throw CalendarError("Некорректный период календаря.")
                }
                let predicate = store.predicateForEvents(withStart: from, end: until, calendars: [calendar])
                let events = store.events(matching: predicate).sorted { $0.startDate < $1.startDate }
                let rows = events.prefix(limit).map { event in
                    let title = event.title?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    return EventItem(id: event.eventIdentifier,
                                     version: event.lastModifiedDate.map(iso.string),
                                     title: title.isEmpty ? "Без названия" : String(title.prefix(100)),
                                     date: event.isAllDay ? day.string(from: event.startDate) : nil,
                                     endDate: event.isAllDay ? day.string(from: event.endDate) : nil,
                                     start: event.isAllDay ? nil : iso.string(from: event.startDate),
                                     end: event.isAllDay ? nil : iso.string(from: event.endDate),
                                     free: event.availability == .free)
                }
                try write(Agenda(events: rows, limited: events.count > limit))
            case "save", "move":
                let isAllDay = request.start == nil
                let startDate = isAllDay ? request.date.flatMap(day.date) : request.start.flatMap(iso.date)
                let endDate = isAllDay ? request.endDate.flatMap(day.date) : request.end.flatMap(iso.date)
                guard let startDate, let endDate, startDate < endDate,
                      let title = request.title, !title.isEmpty,
                      let key = request.key, key.range(of: #"^[a-zA-Z0-9-]+:[1-6]$"#, options: .regularExpression) != nil,
                      let marker = URL(string: "study-assistant://calendar/" + key) else {
                    throw CalendarError("Некорректные данные события.")
                }
                let lockPath = (NSTemporaryDirectory() as NSString).appendingPathComponent("study-assistant-eventkit.lock")
                let lock = open(lockPath, O_CREAT | O_RDWR | O_NOFOLLOW, S_IRUSR | S_IWUSR)
                guard lock >= 0 else { throw CalendarError("Не удалось открыть блокировку календаря.") }
                defer { close(lock) }
                guard flock(lock, LOCK_EX) == 0 else { throw CalendarError("Не удалось заблокировать запись календаря.") }
                store.refreshSourcesIfNecessary()
                let eventKey = "event:" + calendar.calendarIdentifier + ":" + key
                if request.command == "move" {
                    guard let source = request.source,
                          let originalStart = source.start.flatMap(iso.date) ?? source.date.flatMap(day.date),
                          let originalEnd = source.end.flatMap(iso.date) ?? source.endDate.flatMap(day.date),
                          originalStart < originalEnd else {
                        throw CalendarError("Не указан исходный интервал события.")
                    }
                    let destination = store.predicateForEvents(withStart: startDate, end: endDate, calendars: [calendar])
                    let knownId = UserDefaults.standard.string(forKey: eventKey) ?? source.id
                    let alreadyMoved = store.events(matching: destination).contains {
                        $0.eventIdentifier == knownId && $0.startDate == startDate
                            && $0.endDate == endDate && $0.isAllDay == isAllDay
                    }
                    if alreadyMoved {
                        try write(["status": "exists"])
                        return
                    }
                    let original = store.predicateForEvents(withStart: originalStart, end: originalEnd, calendars: [calendar])
                    guard let event = store.events(matching: original).first(where: {
                        $0.eventIdentifier == source.id && $0.startDate == originalStart && $0.endDate == originalEnd
                    }), source.version == event.lastModifiedDate.map(iso.string) else {
                        throw CalendarError("Событие изменилось. Запроси перенос ещё раз.")
                    }
                    event.timeZone = zone
                    event.startDate = startDate
                    event.endDate = endDate
                    event.isAllDay = isAllDay
                    try store.save(event, span: .thisEvent, commit: true)
                    if let identifier = event.eventIdentifier { UserDefaults.standard.set(identifier, forKey: eventKey) }
                    try write(["status": "saved"])
                    return
                }
                let existing = UserDefaults.standard.string(forKey: eventKey).flatMap(store.event(withIdentifier:))
                let predicate = store.predicateForEvents(withStart: startDate, end: endDate, calendars: [calendar])
                if existing?.url == marker || store.events(matching: predicate).contains(where: { $0.url == marker }) {
                    try write(["status": "exists"])
                    return
                }
                let event = EKEvent(eventStore: store)
                event.calendar = calendar
                event.title = title
                event.timeZone = zone
                event.startDate = startDate
                event.endDate = endDate
                event.isAllDay = isAllDay
                event.url = marker
                if request.reminder == true {
                    event.alarms = [EKAlarm(relativeOffset: 0)]
                    if calendar.supportedEventAvailabilities.contains(.free) { event.availability = .free }
                    if let days = request.repeatDays, (2...90).contains(days) {
                        event.recurrenceRules = [EKRecurrenceRule(
                            recurrenceWith: .daily, interval: 1, end: EKRecurrenceEnd(occurrenceCount: days))]
                    }
                }
                try store.save(event, span: .thisEvent, commit: true)
                if let identifier = event.eventIdentifier { UserDefaults.standard.set(identifier, forKey: eventKey) }
                try write(["status": "saved"])
            default:
                throw CalendarError("Неизвестная команда календаря.")
            }
        } catch {
            FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }

    private static func write<T: Encodable>(_ value: T) throws {
        let data = try JSONEncoder().encode(value)
        FileHandle.standardOutput.write(data)
    }
}
