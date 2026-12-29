# Disney World dining vote

A small mobile web app for a large party: everyone enters their name and trip dates, votes on
restaurants (**Want** or **Must**, for any meal or only the ones they pick), and the plan arranges meals by date and flags what can't work.
It has no dependencies beyond Node 18 or newer.

## Run

```sh
PARTY_CODE=pick-something node server.js      # http://localhost:3000
npm test
```

Or with Docker:

```sh
echo 'PARTY_CODE=pick-something' > .env   # optional
docker compose up -d --build
```

In Komodo, make a Stack from this Git repo (branch `main`, file `compose.yaml`) and, if you
want a party code, put `PARTY_CODE` in its environment. `MIN_PARTY` and `MIN_ADULTS` go there too. Set `PORT` there if 3000 is taken. Deploy again to update.

Phones on the same Wi-Fi can use `http://<computer's address>:3000`. For family elsewhere, host it
somewhere with a persistent disk, or put it behind a tunnel, and use HTTPS: over plain HTTP the
party code and PINs travel unprotected.

Settings: `PORT` (3000), `MIN_PARTY` (4; the fewest people in a group, 1 for no minimum), `MIN_ADULTS` (2; the fewest adults in a group, 0 for no minimum), `DATA_FILE` (`data/party.json`, back this up), `PARTY_CODE` (optional;
without it anyone with the address can see names and dates, join, and vote).

The **Top** tab ranks every restaurant with votes. A Must counts as 3 points and a Want
as 1. A No and a Heck no each take 1 away.

New visitors tap **Get started**, which walks them through creating or joining a family, adding its
people, entering dining credits and picking restaurants for each person, or copying a family member's picks (also on the **Vote** tab). Everything can be changed
later from the tabs.

## PINs

Everyone is in a family, and each family has one 4-digit PIN. Whoever creates the family creates the
PIN; anyone joining it, or picking a name in it on a new phone, enters it. Once signed in, a phone can
vote for, edit, add or remove anyone in that family. Five wrong tries lock the family's sign-in for 15
minutes. Someone on their own is a family of one.

If a family forgets theirs, stop the app, clear the PIN (votes are kept) and start it again:

```sh
node reset-pin.js "The Smiths"
# Docker:
docker stop disney-dining
docker run --rm -v disney-dining-data:/data disney-dining-votes node reset-pin.js "The Smiths"
docker start disney-dining
```

## How the plan works

- The party has at most two dinners a night. Everyone there that night joins one of them: the one
  they like best, even if that's a No, but never a Heck no. Someone with no preference goes with their
  family. If the only choices are a Heck no or somewhere they've been, they have no group that night,
  and the plan says so.
- Every group, breakfast or dinner, has at least `MIN_PARTY` people, and `MIN_ADULTS` of them are
  adults (18 and up). People with no preference make up
  the numbers where they're needed. On days with fewer people or adults than that, whoever is there is enough.
- Breakfast has no limit on groups, and only people who asked for it are included.
- An adult's Must brings their whole family, breakfast or dinner. It ranks below a relative's own Musts and
  above their Wants, and it never overrides a Heck no. Without enough credits for everyone, some stay behind.
- Must picks come first: the plan fits as many as it can, then goes for the most points. This is a
  search, not a proof: checked against every possible plan for small random parties, it misses a possible
  Must in about 1 in 100, or 3 in 100 when credits are short. It runs in the background and can take a few seconds on a phone.
- One sit-down per meal per person, up to the daily limit, and no restaurant twice.
- Resort Cafeteria isn't voted on. It fills in for whoever has no dinner on a night, such as a family out of credits. It
  isn't one of the two dinners and has no minimum size, but kids don't go without an adult. Lunch isn't planned.
- **Red** alerts: a must-do that didn't fit. **Yellow**: people who want the same place but can't
  all go together, or someone with no dinner group. **Blue**: wants that didn't fit.

## Dining credits

Each person has an age group: adult (18+), 10–17, kid (3–9) or under 3. Disney gives 10–17s adult credits, but they don't count as adults when groups are made. A family shares two pools of table-service credits for the whole trip, one for
adults (10 and up) and one for kids. Anyone in the family can enter them, and adults get a button for adding kids. Once a family has credits, cards show
what each place costs and the **Plan** tab adds up what each family would use. Under 3s use no credits, and quick-service credits aren't tracked.

The plan stays within each family's credits: Musts first, then Wants, then dinners someone else picked. One
person's Wants stay within an equal share of the family's credits until the others are looked after. A
family without enough credits for everyone skips that last kind. A pool with no number has no limit. To go anyway, tap
**Pay out of pocket** under a meal on the **Plan** tab and choose yourself, relatives or the whole family. That
person then counts as a Must for that place, uses no credits there, and stays signed up if the plan moves it to another day.

Costs are in
`credits.js`, taken from Disney's restaurant pages in December 2026. Only the breakfasts and dinners
in the plan are counted, not lunches or snacks. Check with Disney before relying on them.

## Limits

- It doesn't check real reservation availability, table sizes or which park you're in that day.
  It favours meals in the same area on the same day, but may still suggest two parks.
- The plan is recalculated after every vote, so vote first and book afterwards.
- PINs stop mix-ups and casual meddling, not a determined attacker. Anyone
  signed in can add restaurants, and anyone at all can change meals per day.
- The restaurant list is in `restaurants.js` and its menu links are in `menus.js`. People can
  add a link with any restaurant they add themselves. Only the person
  who added a restaurant can edit or delete it (deleting removes its votes). If they leave the trip,
  it stays as it is. Check Disney's site for meal times and closures.
