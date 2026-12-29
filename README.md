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
want a party code, put `PARTY_CODE` in its environment. Set `PORT` there if 3000 is taken. Deploy again to update.

Phones on the same Wi-Fi can use `http://<computer's address>:3000`. For family elsewhere, host it
somewhere with a persistent disk, or put it behind a tunnel, and use HTTPS: over plain HTTP the
party code and PINs travel unprotected.

Settings: `PORT` (3000), `DATA_FILE` (`data/party.json`, back this up), `PARTY_CODE` (optional;
without it anyone with the address can see names and dates, join, and vote).

The **Top** tab ranks every restaurant with votes. A Must counts as 3 points and a Want as 1.

## PINs

The first time someone picks their name they choose a 4-digit PIN. Picking that name again, on any
phone, asks for it, and only then can its votes and dates be changed. The exception is family: once signed
in, anyone can vote for, edit or remove people in their own family without that person's PIN. A phone stays signed in until
someone switches person. Five wrong tries lock that name's sign-in for 15 minutes.

If someone forgets theirs, stop the app, clear the PIN (votes are kept) and start it again:

```sh
node reset-pin.js "Sam"
# Docker:
docker stop disney-dining
docker run --rm -v disney-dining-data:/data disney-dining-votes node reset-pin.js "Sam"
docker start disney-dining
```

## How the plan works

- Each person gets as many of their **Must** picks as their dates allow, then as many **Want**
  picks. A test checks this against every possible arrangement on random small parties.
- Within that, people are seated together as much as the planner can manage. This part is a good
  guess, not a proven best.
- Only breakfast and dinner are planned; the party isn't booking lunches.
- One sit-down per meal per person, up to the daily limit, and no restaurant twice.
- **Red** alerts: a must-do that cannot fit. **Yellow**: people who want the same place but can't
  all go together. **Blue**: wants that didn't fit.

## Dining credits

People can be put in a family under **Me**, with an age group: adult (10+), kid (3–9) or under 3, the
groups Disney uses. A family shares two pools of table-service credits for the whole trip, one for
adults and one for kids. Anyone in the family can enter them, and adults get a button for adding kids. Once a family has credits, cards show
what each place costs and the **Plan** tab adds up what each family would use. Someone on their own
can be a family of one. Under 3s use no credits, and quick-service credits aren't tracked.

Going over is flagged, but it doesn't change the plan: people can always pay for a meal. Costs are in
`credits.js`, taken from Disney's restaurant pages in December 2026. Only the breakfasts and dinners
in the plan are counted, not lunches or snacks. Check with Disney before relying on them.

## Limits

- It doesn't check real reservation availability, table sizes or which park you're in that day.
  It favours meals in the same area on the same day, but may still suggest two parks.
- The plan is recalculated after every vote, so vote first and book afterwards.
- PINs stop mix-ups and casual meddling, not a determined attacker. Anyone can join any family, and
  then act for its members. Whoever picks a name first
  chooses its PIN, and anyone signed in can add restaurants, and anyone at all can change meals per day.
- The restaurant list is in `restaurants.js` and its menu links are in `menus.js`. People can
  add a link with any restaurant they add themselves. Only the person
  who added a restaurant can edit or delete it (deleting removes its votes). If they leave the trip,
  it stays as it is. Check Disney's site for meal times and closures.
