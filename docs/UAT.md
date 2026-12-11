# Koola Byte POS — User Acceptance Test (UAT) Script

| Item | Value |
|------|-------|
| Version | 1.0 (draft for tester sign-off) |
| Date | 11 December 2026 |
| Environment | UAT — web `https://uat.omuwenga.com`, API `https://api.uat.omuwenga.com` |
| Owner | Business owner (acceptance); developer (technical support) |

---

## 1. Purpose and scope

This script lets shop staff confirm that Koola Byte POS does what the business needs before go-live. Testers follow each step as written and record what they see. They do not need to read code.

**In scope**

- Sign-in, roles, and permissions
- Products, stock, and inventory
- Retail POS, sales history, returns, and corrections
- Debt, payments, and collections
- Customers, Kenya location filters, and the weekly call centre
- Field loads
- Approvals (maker and checker)
- Expenses and employee claims
- Daily notes, leave requests, and target delivery
- Reports
- Module settings
- The phone app

**Out of scope unless the module is switched on for the store:** invoicing, accounting journals, payroll and statutory deductions, multi-branch, suppliers, and barcode label printing.

---

## 2. Environment and access

| Item | Detail |
|------|--------|
| Web app | `https://uat.omuwenga.com` |
| API and admin | `https://api.uat.omuwenga.com` (Django admin at `/admin`) |
| Phone app | UAT build pointing at `https://api.uat.omuwenga.com`. Ask the developer for the build. |
| SMS | UAT never sends live SMS. Messages go to a fake provider, so check the message record, not a phone. |
| Store preset | **Full retail** (Retail POS, call book, reports, barcodes). Add the **Finance pack** for the expense tests (section 6K). Confirm both before test day. |
| Maker-checker | Turn **on** before section 6J (Store configuration). |

### 2.1 Test accounts

The bootstrap accounts below come from `create_users`. **Change every password before testers log in**, then create the extra accounts for the personas that are missing.

| Persona | Username | Default password | What this persona does |
|---------|----------|------------------|------------------------|
| Super Admin | `admin` | `admin123` (change) | Everything: modules, users, roles, store settings, admin override, second-level expense approval |
| Manager | `manager` | `manager123` (change) | Products, inventory, Retail POS, reports, accepts expense claims, approves field loads, decides leave for staff |
| Sales Personnel | `sales` | `sales123` (change) | Retail POS, sales history (own sales only), customers, call centre, daily notes. Views products only. |
| Second Sales Person | `sales2` (create) | — | Same as Sales. Used for "own sales only", call-centre conflicts, and maker-checker. |
| Field Sales | `field1` (create) | — | Field loads. No call centre. |

---

## 3. Test data

1. Run `python manage.py create_users` (if not already done), then `python manage.py seed_uat_sofa_catalog`.
2. The seed creates the **UAT Sofa Craft** products (SKUs start `UAT-SOFA-`) with sizes and colours. It creates **no sales and no stock movements**, so testers record those.
3. Opening stock:
   - Healthy products: 80 units. Variants: 40 units.
   - **Out of stock:** `DACRON`, `WOOD-GLUE`, `FAUX-LEATHER`.
   - **Low stock** (3 units, under the threshold of 5): `STAPLES`, `WEBBING`, `PIPING`, `THROW-COVER`.
4. Create these customers for testing. Use test phone numbers only, never real customers.
   - **UAT Customer A** — phone with 10 digits, County Nairobi, Sub-county Westlands, Ward Kangemi.
   - **UAT Customer B** — phone with fewer than 9 digits (should count as cannot-call).
   - **UAT Customer C** — a county and sub-county that do not match the Kenya location list (for the location cleanup test).
5. To remove the seeded products later, run `python manage.py seed_uat_sofa_catalog --revert`. This does not touch the default users or other data.

---

## 4. How to run the tests

- Run the sections in order. Each test lists what it depends on.
- Mark each test **Pass**, **Fail**, or **Blocked**. Add the date, your name, and a screenshot for any fail.
- Tests marked **(M)** are must-have. They must pass before sign-off.

**Defect severity**

| Severity | Meaning | Examples |
|----------|---------|----------|
| S1 | Stops trading | Cannot complete a sale or payment; stock moves wrongly; data is lost |
| S2 | Wrong result with a workaround | Wrong total in a report; a filter shows the wrong customers |
| S3 | Cosmetic or wording | Label typo; layout slightly off |

An S1 or S2 defect stops sign-off until it is fixed and retested.

---

## 5. Entry and exit criteria

**Entry (before testing starts)**

- Test data seeded and accounts created (section 3).
- Store preset set and maker-checker on (section 2).
- Smoke test A-01 passes.

**Exit (suggested — confirm with the business owner)**

- Every **(M)** test passes.
- No open S1 defects.
- Every open S2 defect has an agreed workaround.
- Every item in section 7 (known gaps) has a decision.

---

## 6. Test cases

Each table lists: **ID**, **Role** (who signs in), **Steps**, **Expected result**, and **Result** (Pass / Fail / Blocked).

### A. Sign-in and access

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| A-01 (M) | Super Admin | Open `https://uat.omuwenga.com`. Sign in as `admin`. | Dashboard loads with no error. | |
| A-02 | — | Sign in with a wrong password. | A clear error appears. You are not signed in. | |
| A-03 (M) | Sales | Sign in as `sales`. Open **Customers → Call centre**. | The call centre opens. | |
| A-04 | Sales | Try to open **System settings**, **Module settings**, or **Roles**. | Not in the menu. Typing the address shows a permission error. | |
| A-05 | Field Sales | Sign in as `field1`. Look for **Call centre**. | Not in the menu. Typing the address shows a permission error. | |
| A-06 | Super Admin | Turn the **Weekly call book** feature off in Module settings. Reload as `sales`. | The call centre is hidden. The API refuses the request (403). Turn it back on afterwards. | |
| A-07 | Any | Sign out. Press Back. Open a page address directly. | You are asked to sign in again. No data is shown. | |
| A-08 (security) | — | Open `https://api.uat.omuwenga.com/api/sales/call-book/?weekday=0` without signing in. | The response is 401 (not signed in). | |

### B. Products and categories

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| B-01 (M) | Manager | Open **Products**. Find `VELVET` (Velvet upholstery fabric). | Selling price 980.00 and cost 650.00. Widths 54" and 60". Colours Cream, Charcoal, Navy, Burgundy. | |
| B-02 | Manager | Create product **UAT Test Chair**, category **UAT Sofa Craft**, price 1,500, cost 900. | The product saves and appears in the list. | |
| B-03 | Manager | Edit the name of **UAT Test Chair** and save. | The new name shows in the list and in POS search. | |
| B-04 | Manager | Export products to CSV. Import the same file unchanged. | No errors. No duplicate products appear. | |
| B-05 | Sales | Open **Products**. Try to edit a product. | You can view products but cannot change them. | |

### C. Stock and inventory

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| C-01 (M) | Manager | Open **Inventory**. Check the low-stock and out-of-stock lists. | Low: `STAPLES`, `WEBBING`, `PIPING`, `THROW-COVER`. Out: `DACRON`, `WOOD-GLUE`, `FAUX-LEATHER`. | |
| C-02 (M) | Manager | Adjust `VELVET` stock up by 10, reason "Stock count". | Stock rises by 10. The movement history shows the date, user, and reason. | |
| C-03 | Manager | Open the stock history for `VELVET`. | Every adjustment and sale appears in order with its quantity. | |
| C-04 | Manager | Create a stock transfer of 5 units. Then undo it. | The transfer moves stock. Undo restores the previous quantities. | |
| C-05 | Manager | Open **Inventory reports**. Compare one total with the product list. | The totals match the product list for the same day. | |
| C-06 | Sales | Try to open **Inventory**. | Not available to Sales Personnel. | |

### D. Retail POS and sales

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| D-01 (M) | Sales | Open **Retail POS**. Search `VELVET`. Add 2 of size 54" and colour Cream. Pay **Cash** with the exact amount. Complete. | The sale completes. The receipt shows items, prices, total, and payment. Stock for that variant drops by 2. | |
| D-02 (M) | Sales | Hold a cart with 2 items. Leave. Reopen it from the held list and complete it. | The held cart comes back unchanged. It is excluded from reports until it is completed. | |
| D-03 | Sales | Add more units than are in stock. | A message on the quantity field. The sale does not complete. | |
| D-04 | Sales | Change a unit price to below the catalog selling price. | Blocked with a message. The sale does not complete. | |
| D-05 | Sales | Sell to a walk-in customer. Then sell to **UAT Customer A**. | Each sale is linked to the customer chosen. | |
| D-06 | Sales | Complete a sale and open the receipt. | The receipt shows a preview first. It prints only when you confirm. | |
| D-07 (M) | Sales | Open **Sales history**. Search for the sale by customer name. | Your sale is found. | |
| D-08 (security) | Sales2 | Sign in as `sales2`. Open **Sales history**. | Sales made by `sales` are **not** listed. Only `sales2`'s own sales appear. | |
| D-09 | Super Admin | Give `sales2` the **View other staff sales** permission in Roles. Reload **Sales history** as `sales2`. | Sales made by `sales` now appear. | |
| D-10 | Manager | Export **Sales history** (Excel or CSV) for today. | The file downloads. Its totals match the screen. (Only if the export feature is on.) | |
| D-11 | Manager | Export the **Payments trail** Excel for today. | Money-in lines match cash and card totals for the day. (Only if the export feature is on.) | |
| D-12 | Sales | Record a past (backfill) sale. | No customer SMS is sent unless you tick the opt-in. | |

### E. Debt, payments, and collections

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| E-01 (M) | Sales | Sell 1 item to **UAT Customer A**. Pay **Pay Later**. | The customer balance shows the amount owed. The debt appears in the customer's history. | |
| E-02 (M) | Sales | Record a debt collection that pays the full balance. Fill in the payer's name and phone. | The balance drops to zero. The payment is recorded against the sale. | |
| E-03 | Sales | Record a collection without the payer's name or phone. | Blocked with a message, when the payer-details feature is on. | |
| E-04 | Super Admin | Move a repayment and its sales to another customer (**Move a repayment to the right customer**). | Both customers' balances update correctly. The sales now belong to the new customer. | |
| E-05 | Super Admin | Move a completed sale to another salesperson. | Customer, amount, and stock stay the same. Sales-by-person now shows the new person. | |
| E-06 (M) (integrity) | Manager | For one day, compare the **Payments trail** total with the **Cash & payments** total. | The two totals match. No payment is counted twice. | |

### F. Returns and corrections

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| F-01 (M) | Sales | Return a completed sale for correction. | The sale becomes a returned sale. Stock and the customer balance are reversed. | |
| F-02 | Sales | Try to send the returned sale again without editing it. | Blocked until the sale is edited. | |
| F-03 (M) | Sales | Edit the returned sale and send it again. | The sale completes once. Stock is deducted once, not twice. | |
| F-04 | Super Admin | Void (refund) a completed sale. | The refund is recorded. Stock returns. The customer balance is reversed. | |
| F-05 | Super Admin | Undo the void. | The sale and its stock go back to how they were before the void. | |

### G. Customers and location filters

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| G-01 (M) | Sales | Create **UAT Customer A** with phone, county, sub-county, and ward. | Saved. Found by name, phone, and customer code. | |
| G-02 | Sales | Search for part of a phone number. | The customer is found. | |
| G-03 (M) | Manager | On the Customers list, filter by county, then sub-county, then ward. | Only matching customers are listed. | |
| G-04 | Manager | Filter for **invalid** locations. Open **UAT Customer C**. Correct the location. | The reason is shown. After the fix, the customer leaves the invalid list. | |
| G-05 | Super Admin | Turn **Kenya location filters** off in Module settings. | The location filters disappear from Customers. The call centre place filter is hidden. | |
| G-06 | Sales | Look at **UAT Customer B** (phone under 9 digits) in the call centre. | The customer is counted as cannot-call and is not on the working list. | |

### H. Weekly call centre

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| H-01 (M) | Sales | Open **Customers → Call centre** on a weekday. | Today is selected. Ten customers per page. The day header names the sub-counties. The summary shows called and not called. | |
| H-02 (M) | Sales | Open a customer and tap **Copy phone number**. | The number is copied. The customer is claimed for the rest of the Nairobi day. | |
| H-03 (M) | Sales2 | Try to open the same customer. | Blocked with a "claimed for today" message. You cannot record a call. | |
| H-04 (M) | Sales | Record **Called** with a note. Reload. | The customer leaves the working list. The call appears in **Who called** for today. | |
| H-05 | Sales | Record **Call later** with a date and a time. | The customer stays off the list until that time. Then they appear at the top. | |
| H-06 | Sales | Record **No answer**, then another customer as **Unreachable**. | Both count as recorded for the week. | |
| H-07 | Sales | Open the same customer again and update the note. | The existing record updates. No duplicate appears. | |
| H-08 | Sales2 | Try to change a note recorded by `sales` today. | Refused with a conflict message. | |
| H-09 | Manager | Open **Who called** for today, then for a past day. | Each call shows the caller's name and outcome. No phone numbers are shown. | |
| H-10 (M) | Manager | Turn on Kenya location filters. Open the place filter. | **County** is enabled. **Sub-county** stays locked until a county is chosen. **Ward** stays locked until a sub-county is chosen. | |
| H-11 (M) | Sales | Choose **Nairobi → Westlands → Kangemi**. | The banner reads "Showing Nairobi · Westlands · Kangemi from every day." Called and not-called customers in that ward from all weekdays are listed. The day chips and single-day ticker are hidden. | |
| H-12 | Sales | Search for a name inside the chosen place. | Search works inside the place. | |
| H-13 | Sales | Tap **All places**. | The normal day list and ticker come back. | |
| H-14 (security) | Sales | Look at the place filter, the banner, and the lists. | Only names are shown. No phone numbers appear. | |
| H-15 | Sales | Open the call centre on a Saturday. | Recording is closed. Customers who were missed are shown. | |
| H-16 | Sales | On the next Monday, open the call centre. | Customers recorded last week are back on the list. Customers not called last week show first. | |

### I. Field loads

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| I-01 (M) | Field Sales | Create a field load listing products and quantities. Submit it. | The load is pending. Shop stock is unchanged. | |
| I-02 (M) | Manager | Approve the field load. | Stock leaves the shop on approval. The movement shows in stock history. | |
| I-03 | Manager | Reject a field load. | No stock moves. | |
| I-04 | Super Admin | Turn field loads off in Module settings. Check the web and the phone as `field1`. | Field loads are hidden on both. | |

### J. Approvals (maker and checker)

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| J-01 (M) | Super Admin | Check that maker-checker is **on** in Store configuration. | It is on. | |
| J-02 (M) | Manager | Submit a change to a product price. | The change appears in **Approvals** as pending. The live price is unchanged. | |
| J-03 | Manager | Try to approve your own change. | Not allowed. A maker cannot approve their own change. | |
| J-04 (M) | Super Admin | Approve the change. | The live price updates. The approval is in the audit trail. | |
| J-05 | Super Admin | Reject a change without giving a reason. | Blocked. A reason is required. | |
| J-06 | Manager | Submit a price change of more than 50%. Do not confirm it. | Blocked until the extreme-price confirmation is ticked. | |
| J-07 | Super Admin | Approve several pending changes that share a batch. | All of them apply together. | |

### K. Expenses and claims

Requires the **Finance pack** and the **Expenses** module.

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| K-01 (M) | Sales | Submit an employee expense claim with an amount and a description. | The claim is pending. It is not counted as an expense. | |
| K-02 (M) | Manager | Accept the claim. | The claim moves to Super Admin. It is still not an expense. | |
| K-03 (M) | Super Admin | Approve the claim. | It counts as an expense and appears in expense totals. | |
| K-04 | Manager | Reject a different claim. | It is not counted in expenses or in trading profit. | |
| K-05 | Super Admin | Open **Expenses → Decisions**. | It opens on today's decisions by default. You can change the date filter. | |
| K-06 | Super Admin | Open **Reports → Trading profit**. Check that a claim waiting for Super Admin is excluded. | Pending-admin and rejected claims are excluded from trading profit. | |

### L. Daily notes and tasks

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| L-01 | Sales | Create a dated note with two checklist rows. Tick one and reload. | The note saves. The tick stays. | |
| L-02 | Manager | Create a must-tick sticky note for `sales`. | It shows for `sales`. It blocks until it is ticked. | |
| L-03 | Sales | Create a daily task with a high priority. | The task shows with the high-priority icon and colour. | |
| L-04 | Sales | Finish a note. Ask `manager` to review it. | `manager` gets the review request and can leave feedback. | |
| L-05 | Manager | Open the day's notes for a returned sale. | The returned-sale task appears in the day's notes. | |

### M. Leave requests

Requires the **Employees** module and the **Leave requests** feature.

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| M-01 (M) | Sales | Request one day of leave. | The request is pending with the manager. | |
| M-02 (M) | Manager | Approve the sales person's leave. | The result is sent to the employee and to the directors (Super Admin). | |
| M-03 | Sales | Request a sick day. | The same flow applies as for leave. | |
| M-04 | Super Admin | Decide a manager's leave request. | The decision is recorded. The result goes to the manager and the directors. | |

### N. Target delivery

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| N-01 | Sales | Sign in. Look at the progress bars. | Daily, monthly, and annual progress are shown. The greeting shows when there are no sticky notes. | |
| N-02 | Sales | Watch the progress screen for a while. | Short daily sales tips rotate. | |

### O. Reports

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| O-01 (M) | Manager | Open the sales report for today. Compare with **Sales history**. | The totals match. | |
| O-02 | Manager | Open **Product profitability**. Rank by total and by unit. | Products rank correctly. Margin % is shown. | |
| O-03 | Manager | Open **Product trends**. Compare two products over a chosen month. | Both products appear on the same chart. | |
| O-04 | Super Admin | Open **Trading profit & COGS**. Export the COGS Excel file. | The file downloads. Its totals match the screen. | |
| O-05 | Sales | Try to open the financial reports. | Not available to Sales Personnel. | |

### P. Module settings, store, and roles

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| P-01 (M) | Super Admin | Open **Module settings**. Check the Full retail features are on. | They are on. Expenses are on only if the Finance pack is on. | |
| P-02 | Super Admin | Turn off one feature. Reload as a user who has it. | The menu item is hidden. The API refuses the request (403). Turn it back on afterwards. | |
| P-03 | Super Admin | Create a role with only Sales permissions. Give it to a new user. | The new user sees only those screens. | |
| P-04 | Super Admin | Change the store name in Store configuration. Print a receipt. | The receipt shows the new store name. | |
| P-05 | Super Admin | Open a customer's detail page. Check the audit trail. | The open is recorded in the audit trail (when audit record opens is on). | |
| P-06 | Super Admin | Change a high-impact setting. | A high-impact badge shows. You must confirm before it saves. | |

### Q. Phone app

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| Q-01 (M) | Sales | Sign in on the phone. Complete a cash sale in Retail POS. | The sale completes. It appears in **Sales history** on the web. | |
| Q-02 (M) | Sales | Open the call centre. Claim a customer. Record **Called**. | The same results as H-02 and H-04. | |
| Q-03 | Sales | Use the place filter: County → Sub-county → Ward. Then tap **All places**. | The dropdowns unlock in order. All places returns to the day list. | |
| Q-04 | Sales | Open the **Who called** tab. | Callers and outcomes are shown. No phone numbers. | |
| Q-05 | Manager | Open **Approvals** on the phone. Approve a pending change. | The change is approved. | |
| Q-06 | Sales | Open **Expenses** decisions (the decisions icon). | It opens on today by default. | |
| Q-07 | Sales | Open **Sales history** on a small phone. Check the search row. | The third icon fits without overlapping the search box. (Known gap — section 7.) | |
| Q-08 | Field Sales | Create and submit a field load on the phone. | The load is pending. Shop stock is unchanged. | |

### R. Stress, reliability, and security

| ID | Role | Steps | Expected result | Result |
|----|------|-------|-----------------|--------|
| R-01 (stress) | Sales | Complete 10 cash sales one after another. | All 10 complete. Stock is correct afterwards. | |
| R-02 (stress) | Sales and Sales2 | Both try to sell the last unit of one item at the same moment. | Only one sale completes. The other gets a stock message. (Known gap — section 7.) | |
| R-03 | Manager | Open the customer list and the call centre with 500 or more customers. | Each page responds within 3 seconds on the UAT network. (Agree this target before testing.) | |
| R-04 (security) | Any | Look at every list, place filter, and export you test. | No phone numbers appear except on a customer's own record and the copy action. | |
| R-05 | Super Admin | Repeat D-01 and E-06 on the next day. | Both pass again with the same results. | |

---

## 7. Known gaps to decide on before sign-off

These are behaviours we know about. Testers must not fail a test for them, but the business owner must decide whether each one is acceptable.

| Gap | Effect | Decision |
|-----|--------|----------|
| Web sales staff cannot open **Sale Approvals** or **Approvals** | They cannot see sale decisions on the web. (They can on the phone.) | |
| Debt-collection decisions appear on both **Approvals** and **Sale Approvals** on the web | The same decision may appear in two places. | |
| Expense decision times use the last-updated time | The decision time can move if a record is edited later. | |
| Mobile sales history search row has a third icon | Check the layout on a small phone (Q-07). | |
| Concurrent checkout on the same item is not fully guaranteed | Two sales could both succeed (R-02). | |

---

## 8. Changes to re-test in this release

- The call-centre day chips now filter by the chosen day. Before, they used the last customer's weekday. Re-test H-01.
- The call-centre place filter (County → Sub-county → Ward) on web and phone. Re-test H-10 to H-14 and Q-03.
- In a place, the list shows called and not-called customers from every weekday. Re-test H-11.
- Expense decisions open on today by default. Re-test K-05 and Q-06.
- Rejected and pending-admin expense claims are excluded from expenses and trading profit. Re-test K-04 and K-06.

---

## 9. Defect log

| ID | Test ID | Severity (S1/S2/S3) | Description | Steps to reproduce | Screenshot | Status |
|----|---------|---------------------|-------------|--------------------|------------|--------|
| | | | | | | |

---

## 10. Sign-off

| Role | Name | Date | Signature | Decision (Accept / Accept with issues / Reject) |
|------|------|------|-----------|--------------------------------------------------|
| Business owner | | | | |
| Store manager | | | | |
| Sales lead | | | | |
| Super Admin (technical) | | | | |
| Developer | | | | |
