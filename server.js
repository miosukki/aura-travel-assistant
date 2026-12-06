
require("dotenv").config();

const express = require("express");
const cors = require("cors");
const OpenAI = require("openai");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const MODEL = process.env.OPENAI_MODEL;

app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.get("/style.css", (req, res) => {
  res.sendFile(path.join(__dirname, "style.css"));
});

app.get("/script.js", (req, res) => {
  res.sendFile(path.join(__dirname, "script.js"));
});

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

const imageCache = new Map();
const flightCache = new Map();

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function apiError(res, status, message) {
  return res.status(status).json({
    success: false,
    error: message
  });
}

/* ------------------ SERVER STATUS ------------------ */

app.get("/api/status", (_req, res) => {
  res.json({
    success: true,
    status: "online",
    assistant: "AURA",
    model: MODEL || "Not configured",
    photoProvider: "Wikimedia Commons",
    flightProvider: "Aviasales Data API",
    aviasalesConfigured: Boolean(process.env.TRAVELPAYOUTS_TOKEN)
  });
});

/* ------------------ TRIP VALIDATION ------------------ */

function normaliseTrip(body = {}) {
  const dates = body.dates || {};

  return {
    departureCountry: String(
      body.departureCountry || body.origin || ""
    ).trim(),

    destinationCountry: String(
      body.destinationCountry || body.destination || ""
    ).trim(),

    minimumBudget: Number(
      body.totalBudgetUSD?.minimum ?? body.minBudget
    ),

    maximumBudget: Number(
      body.totalBudgetUSD?.maximum ?? body.maxBudget
    ),

    travellers: Number(body.travellers),
    experience: String(body.experience || ""),
    dateMode: dates.mode || body.dateMode || "",

    durationDays: Number(
      dates.durationDays ?? body.durationDays ?? body.duration
    ),

    departureDate: dates.departure || body.departureDate || "",
    returnDate: dates.return || body.returnDate || ""
  };
}

function isISODate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
}

function validateTrip(trip) {
  if (!trip.departureCountry || !trip.destinationCountry) {
    return "Please choose both departure and destination countries.";
  }

  if (
    trip.departureCountry.toLowerCase() ===
    trip.destinationCountry.toLowerCase()
  ) {
    return "Departure and destination countries must be different.";
  }

  if (
    !Number.isInteger(trip.minimumBudget) ||
    !Number.isInteger(trip.maximumBudget) ||
    trip.minimumBudget < 300 ||
    trip.maximumBudget > 20000 ||
    trip.minimumBudget >= trip.maximumBudget
  ) {
    return "Budget must be between $300 and $20,000, with the minimum below the maximum.";
  }

  if (
    !Number.isInteger(trip.travellers) ||
    trip.travellers < 1 ||
    trip.travellers > 8
  ) {
    return "Choose between 1 and 8 travellers.";
  }

  const experiences = [
    "Nature and mountains",
    "Cities and architecture",
    "Beaches and relaxation",
    "History and culture",
    "Adventure",
    "Food and local experiences"
  ];

  if (!experiences.includes(trip.experience)) {
    return "Please select a valid travel experience.";
  }

  if (trip.dateMode === "flexible") {
    if (![3, 5, 7, 10, 14, 21, 30].includes(trip.durationDays)) {
      return "Choose a valid trip duration.";
    }
  } else if (trip.dateMode === "specific") {
    if (
      !isISODate(trip.departureDate) ||
      !isISODate(trip.returnDate)
    ) {
      return "Please provide valid departure and return dates.";
    }

    const today = new Date().toISOString().slice(0, 10);

    if (trip.departureDate < today) {
      return "Departure date cannot be in the past.";
    }

    if (trip.returnDate <= trip.departureDate) {
      return "Return date must be after departure date.";
    }
  } else {
    return "Choose specific or flexible dates.";
  }

  return null;
}

function tripDuration(trip) {
  if (trip.dateMode === "flexible") {
    return trip.durationDays;
  }

  return Math.round(
    (
      new Date(`${trip.returnDate}T00:00:00Z`) -
      new Date(`${trip.departureDate}T00:00:00Z`)
    ) / 86400000
  );
}

/* ------------------ WIKIMEDIA PHOTOS ------------------ */

async function wikimediaJSON(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "AURA-Travel-Assistant/1.0 (educational project)"
    },
    signal: AbortSignal.timeout(18000)
  });

  if (!response.ok) {
    throw new Error(`Wikimedia returned HTTP ${response.status}`);
  }

  return response.json();
}

async function findPlaceImage(place, country) {
  const key = `${place.name}|${place.location || ""}|${country}`;

  if (imageCache.has(key)) {
    return imageCache.get(key);
  }

  const queries = [
    `${place.name} ${place.location || ""} ${country}`,
    `${place.name} ${country}`
  ];

  for (const query of queries) {
    try {
      const params = new URLSearchParams({
        action: "query",
        list: "search",
        srsearch: query,
        srnamespace: "6",
        srlimit: "5",
        format: "json",
        origin: "*"
      });

      const search = await wikimediaJSON(
        `https://commons.wikimedia.org/w/api.php?${params}`
      );

      const files = search.query?.search || [];

      if (!files.length) continue;

      const imageParams = new URLSearchParams({
        action: "query",
        titles: files.map(file => file.title).join("|"),
        prop: "imageinfo",
        iiprop: "url|mime",
        iiurlwidth: "1000",
        format: "json",
        origin: "*"
      });

      const details = await wikimediaJSON(
        `https://commons.wikimedia.org/w/api.php?${imageParams}`
      );

      const pages = Object.values(details.query?.pages || {});

      const found = pages.find(page => {
        const info = page.imageinfo?.[0];

        return (
          info &&
          info.mime?.startsWith("image/") &&
          !info.mime.includes("svg") &&
          (info.thumburl || info.url)
        );
      });

      if (found) {
        const info = found.imageinfo[0];

        const image = {
          url: info.thumburl || info.url,
          source: "Wikimedia Commons",
          page: info.descriptionurl || null
        };

        imageCache.set(key, image);
        return image;
      }
    } catch (error) {
      console.warn("Wikimedia photo lookup:", error.message);
    }

    await sleep(500);
  }

  imageCache.set(key, null);
  return null;
}

/* ------------------ AVIASALES DATA API ------------------ */

async function aviasalesRequest(endpoint, params = {}) {
  const token = process.env.TRAVELPAYOUTS_TOKEN;

  if (!token) {
    const error = new Error(
      "Travelpayouts API token is missing. Add TRAVELPAYOUTS_TOKEN to Render Environment."
    );

    error.status = 503;
    throw error;
  }

  const url = new URL(
    `https://api.travelpayouts.com${endpoint}`
  );

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      "X-Access-Token": token
    },
    signal: AbortSignal.timeout(25000)
  });

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = new Error(
      payload.error ||
      payload.message ||
      `Travelpayouts API returned HTTP ${response.status}`
    );

    error.status = response.status;
    throw error;
  }

  return payload;
}

/* ------------------ AIRPORT SEARCH ------------------ */

const airports = [
  { code: "MXP", name: "Milan Malpensa", city: "Milan", country: "Italy" },
  { code: "LIN", name: "Milan Linate", city: "Milan", country: "Italy" },
  { code: "BGY", name: "Bergamo Orio al Serio", city: "Bergamo", country: "Italy" },
  { code: "FCO", name: "Rome Fiumicino", city: "Rome", country: "Italy" },
  { code: "CIA", name: "Rome Ciampino", city: "Rome", country: "Italy" },
  { code: "VCE", name: "Venice Marco Polo", city: "Venice", country: "Italy" },
  { code: "NAP", name: "Naples International", city: "Naples", country: "Italy" },
  { code: "MAD", name: "Madrid Barajas", city: "Madrid", country: "Spain" },
  { code: "BCN", name: "Barcelona El Prat", city: "Barcelona", country: "Spain" },
  { code: "LHR", name: "London Heathrow", city: "London", country: "United Kingdom" },
  { code: "LGW", name: "London Gatwick", city: "London", country: "United Kingdom" },
  { code: "STN", name: "London Stansted", city: "London", country: "United Kingdom" },
  { code: "CDG", name: "Paris Charles de Gaulle", city: "Paris", country: "France" },
  { code: "ORY", name: "Paris Orly", city: "Paris", country: "France" },
  { code: "AMS", name: "Amsterdam Schiphol", city: "Amsterdam", country: "Netherlands" },
  { code: "FRA", name: "Frankfurt Airport", city: "Frankfurt", country: "Germany" },
  { code: "MUC", name: "Munich Airport", city: "Munich", country: "Germany" },
  { code: "BER", name: "Berlin Brandenburg", city: "Berlin", country: "Germany" },
  { code: "ZRH", name: "Zurich Airport", city: "Zurich", country: "Switzerland" },
  { code: "GVA", name: "Geneva Airport", city: "Geneva", country: "Switzerland" },
  { code: "VIE", name: "Vienna International", city: "Vienna", country: "Austria" },
  { code: "PRG", name: "Prague Airport", city: "Prague", country: "Czechia" },
  { code: "WAW", name: "Warsaw Chopin", city: "Warsaw", country: "Poland" },
  { code: "LIS", name: "Lisbon Airport", city: "Lisbon", country: "Portugal" },
  { code: "ATH", name: "Athens International", city: "Athens", country: "Greece" },
  { code: "IST", name: "Istanbul Airport", city: "Istanbul", country: "Turkey" },
  { code: "DXB", name: "Dubai International", city: "Dubai", country: "United Arab Emirates" },
  { code: "DOH", name: "Hamad International", city: "Doha", country: "Qatar" },
  { code: "JFK", name: "John F. Kennedy International", city: "New York", country: "United States" },
  { code: "EWR", name: "Newark Liberty", city: "New York", country: "United States" },
  { code: "LAX", name: "Los Angeles International", city: "Los Angeles", country: "United States" },
  { code: "SFO", name: "San Francisco International", city: "San Francisco", country: "United States" },
  { code: "MIA", name: "Miami International", city: "Miami", country: "United States" },
  { code: "YYZ", name: "Toronto Pearson", city: "Toronto", country: "Canada" },
  { code: "HND", name: "Tokyo Haneda", city: "Tokyo", country: "Japan" },
  { code: "NRT", name: "Tokyo Narita", city: "Tokyo", country: "Japan" },
  { code: "ICN", name: "Incheon International", city: "Seoul", country: "South Korea" },
  { code: "SIN", name: "Singapore Changi", city: "Singapore", country: "Singapore" },
  { code: "BKK", name: "Suvarnabhumi", city: "Bangkok", country: "Thailand" },
  { code: "DEL", name: "Indira Gandhi International", city: "Delhi", country: "India" },
  { code: "SYD", name: "Sydney Kingsford Smith", city: "Sydney", country: "Australia" }
];

app.get("/api/places", (req, res) => {
  const query = String(req.query.query || "").trim().toLowerCase();

  if (query.length < 2) {
    return apiError(res, 400, "Enter at least 2 characters.");
  }

  const places = airports
    .filter(place =>
      place.code.toLowerCase().includes(query) ||
      place.name.toLowerCase().includes(query) ||
      place.city.toLowerCase().includes(query) ||
      place.country.toLowerCase().includes(query)
    )
    .slice(0, 10)
    .map(place => ({
      id: place.code,
      type: "airport",
      name: place.name,
      cityName: place.city,
      iataCode: place.code,
      cityCode: place.code,
      countryCode: place.country,
      label: `${place.city} — ${place.name} (${place.code})`
    }));

  res.json({
    success: true,
    places
  });
});

/* ------------------ FLIGHT SEARCH ------------------ */

function buildAviasalesLink(origin, destination, departureDate, returnDate) {
  const marker = process.env.AVIASALES_MARKER;

  const departure = departureDate.replaceAll("-", "");
  const returning = returnDate.replaceAll("-", "");

  const url = new URL(
    `https://www.aviasales.com/search/${origin}${departure}${destination}${returning}1`
  );

  if (marker) {
    url.searchParams.set("marker", marker);
  }

  return url.toString();
}

app.post("/api/flights", async (req, res) => {
  try {
    const {
      origin,
      destination,
      departureDate,
      returnDate,
      travellers = 1,
      cabinClass = "economy"
    } = req.body || {};

    const from = String(origin || "").trim().toUpperCase();
    const to = String(destination || "").trim().toUpperCase();

    if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
      return apiError(res, 400, "Select valid airport suggestions.");
    }

    if (from === to) {
      return apiError(res, 400, "Departure and arrival places must be different.");
    }

    if (!isISODate(departureDate) || !isISODate(returnDate)) {
      return apiError(res, 400, "Enter valid dates in YYYY-MM-DD format.");
    }

    const today = new Date().toISOString().slice(0, 10);

    if (departureDate < today) {
      return apiError(res, 400, "Departure date cannot be in the past.");
    }

    if (returnDate <= departureDate) {
      return apiError(res, 400, "Return date must be after departure date.");
    }

    if (!Number.isInteger(travellers) || travellers < 1 || travellers > 8) {
      return apiError(res, 400, "Choose between 1 and 8 travellers.");
    }

    const cabins = ["economy", "premium_economy", "business", "first"];

    if (!cabins.includes(cabinClass)) {
      return apiError(res, 400, "Select a valid cabin class.");
    }

    const cacheKey = [
      from,
      to,
      departureDate,
      returnDate,
      travellers,
      cabinClass
    ].join("|");

    if (flightCache.has(cacheKey)) {
      return res.json({
        success: true,
        ...flightCache.get(cacheKey),
        cachedByAura: true
      });
    }

    const departureMonth = departureDate.slice(0, 7);

    const payload = await aviasalesRequest(
      "/aviasales/v3/prices_for_dates",
      {
        origin: from,
        destination: to,
        departure_at: departureMonth,
        return_at: returnDate,
        currency: "usd",
        sorting: "price",
        direct: "false",
        limit: 10,
        page: 1,
        one_way: "false"
      }
    );

    const rawTickets = Array.isArray(payload.data)
      ? payload.data
      : [];

    const offers = rawTickets
      .map((ticket, index) => {
        const price = Number(ticket.price);

        if (!Number.isFinite(price)) return null;

        const ticketDeparture = ticket.departure_at || null;
        const ticketReturn = ticket.return_at || null;

        return {
          id: `${from}-${to}-${index}-${ticketDeparture || ""}`,
          price,
          currency: "USD",
          airlines: ticket.airline ? [ticket.airline] : [],
          slices: [
            {
              origin: from,
              destination: to,
              duration: null,
              stops: Number(ticket.transfers) || 0,
              segments: []
            },
            {
              origin: to,
              destination: from,
              duration: null,
              stops: Number(ticket.return_transfers) || 0,
              segments: []
            }
          ],
          departureAt: ticketDeparture,
          returnAt: ticketReturn,
          bookingLink: buildAviasalesLink(
            from,
            to,
            departureDate,
            returnDate
          ),
          actual: ticket.actual === true,
          foundAt: ticket.found_at || null
        };
      })
      .filter(Boolean)
      .sort((a, b) => a.price - b.price)
      .slice(0, 10);

    const result = {
      mode: "cached",
      provider: "Aviasales",
      currency: "USD",
      search: {
        origin: from,
        destination: to,
        departureDate,
        returnDate,
        travellers,
        cabinClass
      },
      offers,
      message: offers.length
        ? "Cached price estimates found. Check the latest price and availability on Aviasales."
        : "No cached prices found for this route and date. Try another date or nearby airport."
    };

    flightCache.set(cacheKey, result);

    res.json({
      success: true,
      ...result
    });

  } catch (error) {
    console.error("Aviasales flight search error:", error.message);

    let message = error.message || "Aviasales could not search for flights.";

    if (error.status === 401 || error.status === 403) {
      message = "Travelpayouts rejected the API token. Check TRAVELPAYOUTS_TOKEN in Render.";
    }

    if (error.status === 429) {
      message = "Travelpayouts rate limit reached. Try again later.";
    }

    apiError(res, error.status || 502, message);
  }
});

/* ------------------ AI INSTRUCTIONS ------------------ */

function buildInstructions() {
  return `You are AURA, a careful and helpful AI travel assistant.

IMPORTANT:
Always return valid json.
Do not return markdown, code fences, or text outside the json object.

Create a personalised trip plan using the travel request supplied by the user.

GEOGRAPHY:
- Generate exactly 5 real destination candidates inside the requested destination country.
- Never confuse the departure country with the destination country.
- Do not invent places.
- Use accurate names and locations.
- Use Google Maps search URLs for mapUrl.
- Prefer famous, visually distinctive places likely to have photographs on Wikimedia Commons.
- Prefer beaches, landmarks, viewpoints, nature attractions and famous city locations.
- The backend will select up to 4 candidates for which photographs are available.

BUDGET:
- The budget is for the entire group and entire trip, not per person.
- All costs must be in USD.
- Estimate flights, accommodation, food, local transport and activities.
- Do not claim estimates are live prices or confirmed availability.
- If the budget is unrealistic, explain why in budgetStatus.
- costBreakdown.total must equal the sum of its five cost categories.
- Do not double-count accommodation.
- Treat the selected maximum budget as a spending ceiling, not a target.
- Keep estimates realistic for the destination, duration and number of travellers.

ACCOMMODATION:
- Suggest real hotels only if reasonably certain they exist.
- Otherwise suggest genuine areas to stay.
- Do not invent ratings, room availability, or booking confirmations.
- estimatedTotal is the estimated total for the whole group and trip.

TRAVEL ADVICE:
- Give practical, concise advice relevant to the destination and experience.
- If the user selected flexible dates, do not invent exact departure dates, weekdays or calendar periods.
- For flexible dates, give general seasonal advice instead.
- If the user selected specific dates, use those dates accurately.

LANGUAGE:
- All user-facing content must be clear, natural English.

Return this exact json structure:

{
  "introduction": "Short trip introduction",
  "budgetStatus": "Whether the budget is realistic and why",
  "recommendations": [
    {
      "name": "Real place",
      "location": "City or region",
      "description": "Short description",
      "budgetTip": "Practical money-saving or planning tip",
      "mapUrl": "https://www.google.com/maps/search/?api=1&query=..."
    }
  ],
  "costBreakdown": {
    "currency": "USD",
    "flights": 0,
    "accommodation": 0,
    "food": 0,
    "transport": 0,
    "activities": 0,
    "total": 0,
    "explanation": "Explain the estimate"
  },
  "accommodationAdvice": {
    "suggestedAreas": [
      {
        "name": "Area",
        "description": "Why it may suit this trip"
      }
    ],
    "hotelSuggestions": [
      {
        "name": "Hotel or area",
        "location": "City",
        "description": "Short description",
        "estimatedTotal": 0
      }
    ],
    "estimatedTotal": 0,
    "note": "These are estimates, not live hotel offers"
  },
  "travelAdvice": [
    "Practical tip"
  ]
}

All cost values must be non-negative numbers.
Include every field.
Return valid json only.`;
}

/* ------------------ VALIDATE AI RESULT ------------------ */

function validatePlanShape(plan) {
  if (
    !plan ||
    !Array.isArray(plan.recommendations) ||
    plan.recommendations.length === 0
  ) {
    throw new Error(
      "The AI did not return a valid destination recommendation list."
    );
  }

  const costs = plan.costBreakdown;

  const fields = [
    "flights",
    "accommodation",
    "food",
    "transport",
    "activities"
  ];

  if (!costs) {
    throw new Error("The AI did not return a cost breakdown.");
  }

  for (const field of fields) {
    if (
      typeof costs[field] !== "number" ||
      !Number.isFinite(costs[field]) ||
      costs[field] < 0
    ) {
      throw new Error(`The AI returned an invalid ${field} estimate.`);
    }
  }

  costs.total = Math.round(
    fields.reduce((sum, field) => sum + costs[field], 0) * 100
  ) / 100;

  costs.currency = "USD";

  if (!Array.isArray(plan.travelAdvice)) {
    plan.travelAdvice = [];
  }

  if (!plan.accommodationAdvice) {
    plan.accommodationAdvice = {
      suggestedAreas: [],
      hotelSuggestions: [],
      note: "Accommodation costs are estimates, not live offers."
    };
  }

  if (!Array.isArray(plan.accommodationAdvice.suggestedAreas)) {
    plan.accommodationAdvice.suggestedAreas = [];
  }

  if (!Array.isArray(plan.accommodationAdvice.hotelSuggestions)) {
    plan.accommodationAdvice.hotelSuggestions = [];
  }

  if (typeof plan.introduction !== "string") {
    plan.introduction = "";
  }

  if (typeof plan.budgetStatus !== "string") {
    plan.budgetStatus = "";
  }

  if (typeof costs.explanation !== "string") {
    costs.explanation = "";
  }

  return plan;
}

/* ------------------ AI TRIP GENERATION ------------------ */

app.post("/api/plan", async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return apiError(
        res,
        500,
        "OpenAI API key is missing. Check your .env file."
      );
    }

    if (!MODEL) {
      return apiError(
        res,
        500,
        "OPENAI_MODEL is missing from .env."
      );
    }

    const trip = normaliseTrip(req.body);
    const validationError = validateTrip(trip);

    if (validationError) {
      return apiError(res, 400, validationError);
    }

    const durationDays = tripDuration(trip);

    const travelRequest = {
      departureCountry: trip.departureCountry,
      destinationCountry: trip.destinationCountry,
      totalBudgetUSD: {
        minimum: trip.minimumBudget,
        maximum: trip.maximumBudget
      },
      budgetAppliesTo: "All travellers combined for the entire trip",
      travellers: trip.travellers,
      durationDays,
      experience: trip.experience,

      dates: trip.dateMode === "specific"
        ? {
            mode: "specific",
            departure: trip.departureDate,
            return: trip.returnDate
          }
        : {
            mode: "flexible",
            durationDays
          }
    };

    console.log("AURA plan request:", JSON.stringify(travelRequest));

    const response = await openai.responses.create({
      model: MODEL,
      instructions: buildInstructions(),

      input: `
Create a complete personalised travel plan.

IMPORTANT:
Return valid json only.
The response must be one json object.
Do not include markdown or text outside the json object.
Follow the required json structure from the instructions.

Here is the travel request:

${JSON.stringify(travelRequest, null, 2)}
`,

      text: {
        format: {
          type: "json_object"
        }
      }
    });

    const output = response.output_text;

    if (!output) {
      throw new Error("AURA received an empty AI response.");
    }

    let plan;

    try {
      plan = JSON.parse(output);
    } catch {
      console.error("JSON parsing error:", output);
      throw new Error("AURA returned invalid json. Please try again.");
    }

    validatePlanShape(plan);

    const recommendationsWithPhotos = [];

    for (const place of plan.recommendations.slice(0, 5)) {
      if (recommendationsWithPhotos.length >= 4) {
        break;
      }

      const photo = await findPlaceImage(
        place,
        trip.destinationCountry
      );

      if (!photo || !photo.url) {
        console.log(`AURA: No photo found for ${place.name}. Skipping.`);
        continue;
      }

      recommendationsWithPhotos.push({
        ...place,
        image: photo.url,
        imageSource: photo.source,
        imagePage: photo.page
      });

      console.log(
        `AURA: Photo found for ${place.name}. (${recommendationsWithPhotos.length}/4)`
      );
    }

    plan.recommendations = recommendationsWithPhotos;

    res.json({
      success: true,

      trip: {
        departureCountry: trip.departureCountry,
        destinationCountry: trip.destinationCountry,
        travellers: trip.travellers,
        durationDays,
        minimumBudget: trip.minimumBudget,
        maximumBudget: trip.maximumBudget,
        experience: trip.experience,
        dateMode: trip.dateMode
      },

      ...plan
    });

  } catch (error) {
    console.error("AURA plan error:", error);

    let status = error.status || 500;
    let message =
      error.message ||
      "AURA could not generate your travel plan. Please try again.";

    if (error.status === 401) {
      message = "The OpenAI API key was rejected. Check the key in Render.";
    }

    if (error.status === 404) {
      status = 502;
      message = "The selected OpenAI model was not found or is not available.";
    }

    if (error.status === 429) {
      message = "OpenAI rate limit or API quota reached. Check API billing.";
    }

    if (!res.headersSent) {
      apiError(res, status, message);
    }
  }
});

/* ------------------ START SERVER ------------------ */

const server = app.listen(PORT, () => {
  console.log("\n====================================");
  console.log("AURA AI TRAVEL ASSISTANT");
  console.log("====================================");
  console.log(`Server: http://localhost:${PORT}`);
  console.log(`Model: ${MODEL || "NOT CONFIGURED"}`);
  console.log(
    `Aviasales: ${
      process.env.TRAVELPAYOUTS_TOKEN
        ? "CONFIGURED"
        : "NOT CONFIGURED"
    }`
  );
  console.log("Status: ONLINE");
  console.log("====================================\n");
});

server.on("error", error => {
  if (error.code === "EADDRINUSE") {
    console.error(
      `Port ${PORT} is already in use. Stop the old server first.`
    );
  } else {
    console.error("AURA server error:", error);
  }
});

server.on("close", () => {
  console.log("AURA server has stopped.");
});
