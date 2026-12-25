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
docker build -t disney-dining-votes .
docker run -d -p 3000:3000 -e PARTY_CODE=pick-something -v dining:/data --restart unless-stopped disney-dining-votes
```

Phones on the same Wi-Fi can use `http://<computer's address>:3000`. For family elsewhere, host it
somewhere with a persistent disk, or put it behind a tunnel, and use HTTPS: over plain HTTP the
party code and PINs travel unprotected.

Settings: `PORT` (3000), `DATA_FILE` (`data/party.json`, back this up), `PARTY_CODE` (none: anyone
with the address can edit).

The **Top** tab ranks every restaurant with votes. A Must counts as 3 points and a Want as 1.

## PINs

The first time someone picks their name they choose a 4-digit PIN. Picking that name again, on any
phone, asks for it, and only then can its votes and dates be changed. A phone stays signed in until
someone switches person. Five wrong tries lock that name's sign-in for 15 minutes.

If someone forgets theirs, stop the app, clear the PIN (votes are kept) and start it again:

```sh
node reset-pin.js "Sam"
# Docker, using your container's name:
docker stop NAME && docker run --rm -v dining:/data disney-dining-votes node reset-pin.js "Sam" && docker start NAME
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

## Limits

- It doesn't check real reservation availability, table sizes or which park you're in that day.
  It favours meals in the same area on the same day, but may still suggest two parks.
- The plan is recalculated after every vote, so vote first and book afterwards.
- PINs stop mix-ups and casual meddling, not a determined attacker. Whoever picks a name first
  chooses its PIN, and anyone in the party can add restaurants or change meals per day.
- The restaurant list is in `restaurants.js`. Check Disney's site for meal times and closures.
