# Shifts

How a shift is opened, recorded and closed, and what attendants see. Mistakes
found after close are in [Corrections](CORRECTIONS.md).

## Open a shift

Administrators open shifts (desktop and phone **Shifts → Open shift**).

1. Choose the attendant. Their pay plan is shown.
2. **Date** starts at today. For a shift that was missed, pick its real day.
   NexGen refuses a future day, a day before the last closed shift (the pump
   readings must stay in order) and a day whose payroll is already calculated.
3. Count the cash in the till and check the M-Pesa balance of the account this
   shift will use. **Opening cash** and **Opening M-Pesa** start at 0; type
   the real amounts. Nothing is copied from the last shift.
4. Open. Pump opening readings continue from the last closing readings.

## During the shift

On desktop and phone a shift page has four parts: **Readings** (opens first),
**Money** (counts, credit sales, fuel on account, expenses, debt payments,
money added/removed), **Close** (pay and the result) and **History**
(activity, original close, corrections). A closed shift opens on **Result**.

On the phone an open shift shows three steps under the attendant's name:
**Readings**, **Count** and (administrators) **Close**. Each turns green with a
tick when done; tap one to do it. Close lights up once the count is in. The
small arrows beside the name go to the previous and next shift. Recording
has four tabs in the order the work happens: Readings, Debts, Money out, Count.

Record, through their own forms:

- **Readings:** the closing figure on each pump's display. NexGen keeps a
  running total past each meter rollover; screens show the pump's own figure.
- **Debts** (Add debt): tap Customer for the list of customers (search at the
  top), then Petrol, Diesel or Other, then litres or amount: type either and the
  other fills in at this shift's pump price. A KES 10,000 sale is kept as
  exactly KES 10,000. Other (oil, gas, a cash loan) is an amount only, for money
  customers. For a money customer an optional **Description** box (vehicle,
  driver, what Other was) is added after the fuel line, e.g. "Diesel 10 L at
  227.00 · KCA 123A", and shows on the shift and the customer's statement.
  A money customer owes the amount; an invoice customer's fill goes
  on their next invoice. Breaking a customer's limit needs an administrator's
  approval ([Customers](CUSTOMERS.md)). Fuel on account can't be more than that
  fuel's pumps sold on the shift, checked at close.
- **Expenses** paid from the till (never wages).
- **Debt payments**: a customer paying old credit into this till. For M-Pesa
  the **M-Pesa code** (10 letters and digits) is required, and a code already on
  another payment is refused.
- **Cash remaining** and **M-Pesa balance**: the money actually held now,
  including the opening funds. Do not subtract the opening float.
- **Direct wage paid from this shift** (close form): for a daily-paid
  attendant it starts at what the plan earned this shift; change it only if a
  different amount was taken from the till. Weekly and monthly pay starts at 0.
  A typed amount stays on that device until close.

While a shift is open an administrator removes a wrong entry with the bin icon;
it is kept, marked reversed. Two devices saving an older copy get a
conflict message instead of overwriting each other.

**History** (latest first) keeps who did what and when: readings and the cash/M-Pesa count
when first entered and every later change (old → new), opening readings
changed, each expense, credit sale, invoice fuel and payment, and an expense,
credit sale, invoice fuel or debt payment removed (or invoice fuel changed). Saves made while typing by one person within 10 minutes
read as one line; a figure changed and put back drops out. Changes from the desktop say
**Station PC** (it has no sign-in). Nothing in History can be changed or
deleted; there is no restore: type the right figure again.

**Money added / removed** (administrators): cash or M-Pesa put into or taken
out of the till that is not a sale, expense, wage or customer payment, such as
extra float, cash taken to the safe or bank mid-shift, or the owner taking
money. Enter method, direction, amount, reference and reason. A wrong one is
reversed, never deleted.

## Close

In **Close**, press **Close shift**. NexGen checks that the readings and the
cash/M-Pesa count are saved (no tick boxes), shows the pay taken and the
result, and closes on one more press. **Notes** (optional) keeps anything to
remember about the shift; it shows on the closed shift's Result. It works out:

```text
expected = opening cash + opening M-Pesa + sales from the pumps
           - credit sales - fuel on account - expenses - wage paid
           + debt payments + money added - money removed
short / over = cash remaining + M-Pesa balance - expected
```

Example: opening 5,000, sales 10,000, credit sales 1,000, fuel on account
2,000, expenses 1,000, debt payments 500 gives expected 11,500. Holding 11,500
balances; holding 11,200 is 300 short.

- A shortage goes on the attendant's Shortages list
  ([Staff and pay](STAFF-AND-PAY.md)). Pay is never reduced for it.
- A surplus belongs to the station.
- Shift earnings are worked out from the pay plan at close.
- Tank stock is reduced by what the pumps sold, oldest fuel first (FIFO cost).

NexGen does not estimate or subtract M-Pesa fees.

## After close

The shift and reports show **current figures**, including later corrections.
**Original close → View original figures** shows what was saved at close.
Reports use the same current figures, and history exports have both.

Shifts opened before update #16 keep their old method: they record money
received instead of opening and closing balances.

## What attendants see on the phone

Bottom bar: **Home, My Shift, My Account, Credits, More**.

- Home: whether a shift is open, each tank's level as a bar (red when low),
  and "Fuel is low" warnings. Admins see the same tanks on their home screen.
- Home: **Record my shift** opens their open shift on the readings.
- My Shift: their own shifts. An open shift is **blind**: they record readings,
  money, credits and expenses but see no expected total or shortage until an
  administrator closes it. The pump's own money meter still shows its sales.
- My Account: their pay and, on its own tab, their shortages.
- Credits: money customers, who owes most first, with balances and limits (no phone numbers or
  statements). Invoice customers appear by name only, to record fuel.
- More: pumps, tanks, today's prices.

They never see stock value or cost, dips and deliveries, the day's sales or
reports, other employees' pay, suppliers, payroll, settings or corrections.
The server enforces this, not just the screens.
