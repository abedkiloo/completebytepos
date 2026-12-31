# Leave requests

One day off or one sick day. Staff, including sales, ask in **My leave**. A manager approves or declines on **Leave approvals**. A manager’s own request goes to a director. The result is texted to the employee and to the directors.

**Screens (web)**
- `/employees/leave` — My leave (KPIs + history). Managers default to Approvals (`?view=requests`) and can open Team coverage (`?view=coverage`).
- `/employees/leave/settings` — monthly allowance only (not mixed with Approve / Decline).
- Day detail (dialog) always shows the staff note, status, and manager note (or “No manager note” / “Waiting for decision”). After a decision, a manager or director who may decide that day can edit the manager note (0–1000 characters) without changing approve or decline. Staff still see the note read-only.

**Screens (mobile)**
- More → **Leave** (`/leave`) — same jobs: Mine / Requests / Coverage for approvers; request sheet; day-detail sheet with both notes; decline requires a note; after a decision an approver can edit the manager note.
- `/leave/settings` — allowance only (approvers).

Each person may request one day off in a calendar month. A manager or director can raise or lower that number for everyone, or set a different number for one person, from 0 to 31. Sick days are not counted. A declined day does not use the allowance. Days already approved stay when the number is lowered. Declining requires a note to staff.

Managers see team history (all statuses), filterable by person and status. Team coverage is a Monday–Sunday grid; pending counts as off. Coverage and allowance APIs require `employees.leave_approve`.

Director is a job role and a Legacy default. Pick it on the user form when Job role is None, or assign the Director job role. A person cannot decide their own day.

The Employees module and the Leave requests switch must be on. Each note is at most 1000 characters. A declined day still needs a non-blank manager note after the decision. Editing the manager note does not send SMS. A day off is today through 90 days ahead. A sick day is from 2 days ago through 30 days ahead.

**Public APIs**
- `GET/POST /api/employees/leave-requests/`
- `POST /api/employees/leave-requests/<id>/decide/`
- `PATCH /api/employees/leave-requests/<id>/note/` — manager note after decide; gated by `employees.leave_requests` and `employees.leave_approve`
