"""Regenerate the synthetic Mindbody v6 capture. No network or source accounts."""
import copy
from datetime import datetime, timedelta
import json
from pathlib import Path

SITE = 731205
PROGRAM = {"Id": 11, "Name": "Group classes", "ScheduleType": "Class"}


def pages(field, records):
    limit = 100
    return [
        {
            "PaginationResponse": {
                "RequestedLimit": limit,
                "RequestedOffset": offset,
                "PageSize": len(records[offset:offset + limit]),
                "TotalResults": len(records),
            },
            field: records[offset:offset + limit],
        }
        for offset in range(0, len(records) or 1, limit)
    ]


first_names = ["Amélie", "Sofía", "Hana", "Layla", "Jasper", "Chidera",
               "Rafa", "Mei", "Neha", "Dara", "Jules", "Inez"]
last_names = ["Nguyễn", "Okafor", "García", "Rossi", "Kwon", "Nasser", "Åberg", "Rao",
              "Chen", "Santos", "Bennett", "Núñez", "Singh", "Khan", "Silva", "Patel",
              "Jordan", "Mori", "Costa", "Martin"]
clients = [
    {"Id": f"{i:06d}", "UniqueId": 10000 + i, "FirstName": first_names[(i - 1) % 12],
     "LastName": last_names[(i - 1) // 12], "Email": f"harbor.member{i:03d}@example.com",
     "Active": i <= 228, "AccountBalance": {1: -47.25, 2: 18.75, 7: -12}.get(i, 0),
     "SendAccountEmails": i % 3 != 0, "SendScheduleEmails": i % 3 != 0, "SendPromotionalEmails": i % 7 == 0,
     "Status": "Active" if i <= 228 else "Expired", "Action": "None"}
    for i in range(1, 241)
]
clients[0].update(Notes=("Use the quiet entrance after evening class. " * 42),
                  PhotoUrl="https://example.com/private/mindbody-photo-1.jpg")
clients[1]["Email"] = "Harbor.Member002@Example.com"
clients[228]["Email"] = None
clients[237]["Action"] = "Removed"
clients[238]["AccountBalance"] = None
clients[239]["Active"] = True
clients[239]["Email"] = None
clients.append(copy.deepcopy(clients[7]))

staff = [
    {"Id": 70 + i, "FirstName": name.split()[0], "LastName": name.split()[1],
     "Name": name, "Email": f"harbor.teacher{i}@example.com", "ClassTeacher": True}
    for i, name in enumerate(["Léa Duarte", "Noah Flores", "地原 美咲", "Anton Reed", "Mara Nasr"])
]
staff[-1]["EmploymentEnd"] = "2026-11-30T00:00:00"
staff[1]["Bio"] = "Yoga and breathwork instructor. " * 70
locations = [
    {"Id": 1, "SiteID": SITE, "Name": "Harborlight Chicago", "Address": "42 Harbor Walk",
     "City": "Chicago", "StateProvCode": "IL", "PostalCode": "60601"},
    {"Id": 2, "SiteID": SITE, "Name": "Harborlight New York", "Address": "19 East Pier",
     "City": "New York", "StateProvCode": "NY", "PostalCode": "10002"},
]
services = [
    {"Id": 5000 + i, "ClientID": client["Id"], "ProductId": 201, "SiteId": SITE,
     "ActiveDate": "2026-09-01T00:00:00", "ExpirationDate": "2027-07-01T05:00:00Z",
     "PaymentDate": "2026-08-31T18:20:00", "Name": "Harbor 10-class pass · otoño",
     "Program": PROGRAM, "Count": 10, "Remaining": 5 if i == 1 else i % 7 + 2,
     "Current": True, "Returned": False, "Action": "None"}
    for i, client in enumerate(clients[:232], 1)
]
services[213].update(Current=False, Returned=True)
services[214].update(Current=False, ExpirationDate="2026-10-01T05:00:00Z")
services.append({**services[216], "Id": 6001, "Name": "Unlimited membership", "Count": 0, "Remaining": 999999})

schedule, visits = [], []
waiters = [
    {"Id": 8102, "ClassId": 3010, "Client": {"Id": "000003"},
     "RequestDateTime": "2026-12-01T08:10:00-06:00", "Web": True, "VisitRefNo": 0},
    {"Id": 8101, "ClassId": 3010, "Client": {"Id": "000002"},
     "RequestDateTime": "2026-12-01T07:55:00-06:00", "Web": True, "VisitRefNo": 0},
]
for i in range(26):
    place = locations[0 if i == 10 else i % 2]
    is_history = i < 10
    archived = i == 24
    cancelled = i == 23
    # The last class is 01:30 on the fall-back day in New York. A bare local
    # time is ambiguous, so the importer must report it rather than pick a fold.
    if i == 25:
        start = datetime(2026, 11, 1, 1, 30)
    elif i == 10:
        start = datetime(2026, 12, 7, 18, 15)
    else:
        start = datetime(2026, 11, 9, 7) + timedelta(days=i) if is_history else datetime(2026, 12, 8, 7) + timedelta(days=i - 11)
    end = start + timedelta(minutes=55)
    class_id = 3000 + i
    title = ("Mat & Breath" if i % 2 != 1 else "Slow Flow · équilibre")
    if archived:
        title = "Archived Workshop"
    if i == 25:
        title = "Ambiguous Fall Class"
    roster = []
    indices = [1] if i == 10 else [] if archived or cancelled or i == 25 else [1 + (i * 9 + j) % 200 for j in range(9)]
    for j, client in enumerate(indices):
        late = is_history and j == 8
        signed_in = is_history and j < 7
        missed = is_history and j == 7
        roster.append({
            "Id": 90000 + i * 10 + j, "ClassId": class_id, "ClientId": clients[client - 1]["Id"],
            "SiteId": SITE, "ServiceId": services[client - 1]["Id"], "StaffId": staff[i % 4]["Id"],
            "LocationId": place["Id"], "SignedIn": signed_in, "Missed": missed, "LateCancelled": late,
            "WebSignup": j < 6, "MakeUp": False, "Action": "None",
            "LastModifiedDateTime": "2026-11-20T16:45:00Z",
        })
    row = {
        "Id": class_id, "ClassScheduleId": 410 + i % 2, "Location": place,
        "Staff": {"Id": staff[i % 4]["Id"], "DisplayName": staff[i % 4]["FirstName"]}, "Resource": {"Id": 20 + i % 2, "Name": "Salle A" if i % 2 == 0 else "North Loft"},
        "ClassDescription": {"Id": 90 + i % 2, "Name": title, "Program": PROGRAM,
                             "Description": ("Breathe deeply. Move at your own pace. " * 55 if i == 10 else "All levels. Equipment is provided.")},
        "StartDateTime": start.isoformat(), "EndDateTime": end.isoformat(),
        "MaxCapacity": 1 if i == 10 else 12, "WebCapacity": 1 if i == 10 else 8,
        "Active": not archived, "IsCanceled": cancelled,
        "TotalBooked": sum(not v["LateCancelled"] for v in roster),
        "TotalSignedIn": sum(v["SignedIn"] for v in roster),
        "WebBooked": sum(v["WebSignup"] and not v["LateCancelled"] for v in roster),
        "TotalBookedWaitlist": len(waiters) if i == 10 else 0,
        "IsWaitlistAvailable": i != 12, "WaitListSize": 5,
    }
    if i == 10:
        row.update(VirtualStreamLink="https://example.com/private/class-3010",
                   ClassNotes="Staff: chairs belong in the north cupboard.")
        row["ClassDescription"]["ImageURL"] = "https://example.com/private/class-image.jpg"
    schedule.append(row)
    visits.append({"Class": {**row, "Visits": roster}})

capture = {
    "schema": "mindbody-public-api-v6", "siteId": SITE, "currency": "USD",
    "capturedAt": "2026-12-02T08:00:00Z", "primaryLocationId": 1,
    "locationTimeZones": {"1": "America/Chicago", "2": "America/New_York"},
    "publishTimetable": True,
    "clients": pages("Clients", clients), "staff": pages("StaffMembers", staff),
    "locations": pages("Locations", locations), "classes": pages("Classes", schedule),
    "clientServices": [pages("ClientServices", services[:120]), pages("ClientServices", services[120:])], "classVisits": visits,
    "waitlistEntries": pages("WaitlistEntries", waiters),
}
Path(__file__).with_name("harborlight-studio.json").write_text(
    json.dumps(capture, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
