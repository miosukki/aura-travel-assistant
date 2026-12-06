/* =====================================================
   AURA — AI TRAVEL ASSISTANT BACKEND
   OpenAI + Wikimedia Commons + Duffel
===================================================== */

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

// Serve AURA website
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
    flightProvider: "Duffel",
    duffelConfigured: Boolean(process.env.DUFFEL_ACCESS_TOKEN)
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
    throw new Error(
      `Wikimedia returned HTTP ${response.status}`
    );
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

      const pages = Object.values(
        details.query?.pages || {}
      );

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
      console.warn(
        "Wikimedia photo lookup:",
        error.message
      );
    }

    await sleep(500);
  }

  imageCache.set(key, null);
  return null;
}
/* ------------------ DUFFEL API ------------------ */

async function duffelRequest(path, options = {}) {
  const token = process.env.DUFFEL_ACCESS_TOKEN;

  if (!token) {
    const error = new Error(
      "Duffel token is missing. Add DUFFEL_ACCESS_TOKEN to your .env file."
    );

    error.status = 503;
    throw error;
  }

  const response = await fetch(
    `https://api.duffel.com${path}`,
    {
      ...options,

      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Duffel-Version": "v2",
        Authorization: `Bearer ${token}`,
        ...(options.headers || {})
      },

      signal: AbortSignal.timeout(60000)
    }
  );

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    const message =
      payload.errors?.map(item => item.message).filter(Boolean).join("; ") ||
      payload.error?.message ||
      `Duffel API returned HTTP ${response.status}`;

    const error = new Error(message);
    error.status = response.status;

    throw error;
  }

  return payload;
}

/* ------------------ AIRPORT SEARCH ------------------ */

app.get("/api/places", async (req, res) => {
  const query = String(req.query.query || "").trim();

  if (query.length < 2) {
    return apiError(
      res,
      400,
      "Enter at least 2 characters to search for a city or airport."
    );
  }

  try {
    const payload = await duffelRequest(
      `/places/suggestions?${new URLSearchParams({ query })}`
    );

    const places = (payload.data || []).map(place => ({
      id: place.id,
      type: place.type,
      name: place.name,

      cityName:
        place.city_name ||
        place.city?.name ||
        "",

      iataCode: place.iata_code || "",

      cityCode:
        place.iata_city_code ||
        place.city?.iata_code ||
        "",

      countryCode: place.iata_country_code || "",

      label: [
        place.name,
        place.city_name || place.city?.name,
        place.iata_code
      ].filter(Boolean).join(" — ")
    }));

    res.json({
      success: true,
      places
    });

  } catch (error) {
    console.error(
      "Duffel place search error:",
      error.message
    );

    apiError(
      res,
      error.status || 502,
      error.message
    );
  }
});

/* ------------------ FLIGHT OFFER FORMAT ------------------ */

function simplifyOffer(offer) {
  const slices = (offer.slices || []).map(slice => {
    const segments = (slice.segments || []).map(segment => ({
      airline:
        segment.operating_carrier?.name ||
        segment.marketing_carrier?.name ||
        "Airline not provided",

      flightNumber:
        segment.marketing_carrier_flight_number || null,

      origin: {
        code: segment.origin?.iata_code || "",
        name: segment.origin?.name || "",
        city: segment.origin?.city_name || ""
      },

      destination: {
        code: segment.destination?.iata_code || "",
        name: segment.destination?.name || "",
        city: segment.destination?.city_name || ""
      },

      departingAt: segment.departing_at || null,
      arrivingAt: segment.arriving_at || null
    }));

    return {
      origin:
        slice.origin?.iata_code ||
        segments[0]?.origin.code ||
        "",

      destination:
        slice.destination?.iata_code ||
        segments.at(-1)?.destination.code ||
        "",

      duration: slice.duration || null,

      stops: Math.max(0, segments.length - 1),

      segments
    };
  });

  return {
    id: offer.id,

    price: Number(offer.total_amount),

    currency: offer.total_currency || "USD",

    airlines: [
      ...new Set(
        slices.flatMap(slice =>
          slice.segments.map(segment => segment.airline)
        )
      )
    ],

    slices,

    expiresAt: offer.expires_at || null,

    passengerCount: offer.passengers?.length || null,

    conditions: {
      refundable:
        offer.conditions?.refund_before_departure?.allowed ?? null,

      changeable:
        offer.conditions?.change_before_departure?.allowed ?? null
    }
  };
}

/* ------------------ FLIGHT SEARCH ------------------ */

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

    if (
      !/^[A-Z]{3}$/.test(from) ||
      !/^[A-Z]{3}$/.test(to)
    ) {
      return apiError(
        res,
        400,
        "Select valid airport or city suggestions."
      );
    }

    if (from === to) {
      return apiError(
        res,
        400,
        "Departure and arrival places must be different."
      );
    }

    if (
      !isISODate(departureDate) ||
      !isISODate(returnDate)
    ) {
      return apiError(
        res,
        400,
        "Enter valid dates in YYYY-MM-DD format."
      );
    }

    const today = new Date().toISOString().slice(0, 10);

    if (departureDate < today) {
      return apiError(
        res,
        400,
        "Departure date cannot be in the past."
      );
    }

    if (returnDate <= departureDate) {
      return apiError(
        res,
        400,
        "Return date must be after departure date."
      );
    }

    if (
      !Number.isInteger(travellers) ||
      travellers < 1 ||
      travellers > 8
    ) {
      return apiError(
        res,
        400,
        "Choose between 1 and 8 travellers."
      );
    }

    const cabins = [
      "economy",
      "premium_economy",
      "business",
      "first"
    ];

    if (!cabins.includes(cabinClass)) {
      return apiError(
        res,
        400,
        "Select a valid cabin class."
      );
    }

    const passengers = Array.from(
      { length: travellers },
      () => ({ type: "adult" })
    );

    const requestBody = {
      data: {
        cabin_class: cabinClass,
        passengers,

        slices: [
          {
            origin: from,
            destination: to,
            departure_date: departureDate
          },
          {
            origin: to,
            destination: from,
            departure_date: returnDate
          }
        ],

        max_connections: 2
      }
    };

    console.log(
      `Duffel flight search: ${from} → ${to}; ${departureDate} to ${returnDate}; ${travellers} traveller(s)`
    );

    const payload = await duffelRequest(
      "/air/offer_requests?return_offers=true",
      {
        method: "POST",
        body: JSON.stringify(requestBody)
      }
    );

    const offerRequest = payload.data || {};

    const offers = (offerRequest.offers || [])
      .map(simplifyOffer)
      .filter(offer => Number.isFinite(offer.price))
      .sort((a, b) => a.price - b.price)
      .slice(0, 10);

    res.json({
      success: true,

      mode: offerRequest.live_mode ? "live" : "test",

      offerRequestId: offerRequest.id || null,

      currency: offers[0]?.currency || null,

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
        ? "Flight offers found. Prices and availability may change."
        : "No offers were returned. Try different dates or nearby airports."
    });

  } catch (error) {
    console.error(
      "Duffel flight search error:",
      error.message
    );

    let message =
      error.message ||
      "Duffel could not search for flights.";

    if (error.status === 401) {
      message =
        "Duffel rejected the API token. Check DUFFEL_ACCESS_TOKEN in .env.";
    }

    if (error.status === 429) {
      message =
        "Duffel rate limit reached. Wait a little and try again.";
    }

    apiError(
      res,
      error.status || 502,
      message
    );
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
    throw new Error(
      "The AI did not return a cost breakdown."
    );
  }

  for (const field of fields) {
    if (
      typeof costs[field] !== "number" ||
      !Number.isFinite(costs[field]) ||
      costs[field] < 0
    ) {
      throw new Error(
        `The AI returned an invalid ${field} estimate.`
      );
    }
  }

  costs.total = Math.round(
    fields.reduce(
      (sum, field) => sum + costs[field],
      0
    ) * 100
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
      return apiError(
        res,
        400,
        validationError
      );
    }

    const durationDays = tripDuration(trip);

    const travelRequest = {
      departureCountry: trip.departureCountry,
      destinationCountry: trip.destinationCountry,

      totalBudgetUSD: {
        minimum: trip.minimumBudget,
        maximum: trip.maximumBudget
      },

      budgetAppliesTo:
        "All travellers combined for the entire trip",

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

    console.log(
      "AURA plan request:",
      JSON.stringify(travelRequest)
    );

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
      throw new Error(
        "AURA received an empty AI response."
      );
    }

    let plan;

    try {
      plan = JSON.parse(output);

    } catch (error) {
      console.error("JSON parsing error:", output);

      throw new Error(
        "AURA returned invalid json. Please try again."
      );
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
        console.log(
          `AURA: No photo found for ${place.name}. Skipping.`
        );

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

    if (recommendationsWithPhotos.length === 0) {
      console.warn(
        "AURA: No destination photos were found."
      );
    }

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

    if (error.status === 400) {
      message = error.message;
    }

    if (error.status === 401) {
      message =
        "The OpenAI API key was rejected. Check the key in .env.";
    }

    if (error.status === 404) {
      status = 502;

      message =
        "The selected OpenAI model was not found or is not available to this API project.";
    }

    if (error.status === 429) {
      message =
        "OpenAI rate limit or API quota reached. Check your API billing and try again later.";
    }

    if (!res.headersSent) {
      apiError(res, status, message);
    }
  }
});
/* ------------------ DREAM DESTINATION AI ------------------ */

async function wikipediaJSON(url) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": "AURA-Travel-Assistant/1.0 (educational project)"
    },
    signal: AbortSignal.timeout(18000)
  });

  if (!response.ok) {
    throw new Error(`Wikipedia returned HTTP ${response.status}`);
  }

  return response.json();
}

/*
  Verify the AI recommendation against a real Wikipedia article.
  The photo is taken from that article, so it corresponds to the
  verified destination rather than a generic image search.
*/
async function verifyDreamDestination(placeName, city, country) {
  const query = [placeName, city, country]
    .filter(Boolean)
    .join(" ");

  const searchParams = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: query,
    srlimit: "6",
    format: "json",
    origin: "*"
  });

  const search = await wikipediaJSON(
    `https://en.wikipedia.org/w/api.php?${searchParams}`
  );

  const matches = search.query?.search || [];

  if (!matches.length) return null;

  const normalizedPlace = String(placeName || "").toLowerCase();
  const normalizedCity = String(city || "").toLowerCase();

  const ranked = matches.map(item => {
    const title = item.title.toLowerCase();
    let score = 0;

    if (title === normalizedPlace) score += 10;
    if (title.includes(normalizedPlace)) score += 5;
    if (normalizedCity && title.includes(normalizedCity)) score += 2;

    return { ...item, score };
  }).sort((a, b) => b.score - a.score);

  const chosen = ranked[0];

  const summaryUrl =
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(chosen.title.replace(/ /g, "_"))}`;

  let summary = null;

  try {
    const response = await fetch(summaryUrl, {
      headers: {
        "User-Agent": "AURA-Travel-Assistant/1.0 (educational project)"
      },
      signal: AbortSignal.timeout(18000)
    });

    if (response.ok) {
      summary = await response.json();
    }

  } catch (error) {
    console.warn("Wikipedia summary lookup:", error.message);
  }

  if (!summary || summary.type === "disambiguation") {
    return null;
  }

  const thumbnail =
    summary.thumbnail?.source ||
    summary.originalimage?.source ||
    null;

  return {
    verifiedName: summary.title || chosen.title,
    description: summary.extract || "",
    image: thumbnail,
    article: summary.content_urls?.desktop?.page ||
      `https://en.wikipedia.org/wiki/${encodeURIComponent(chosen.title.replace(/ /g, "_"))}`,
    source: "Wikipedia"
  };
}

/* ------------------ DREAM DESTINATION ENDPOINT ------------------ */

app.post("/api/dream-destination", async (req, res) => {
  try {
    if (!process.env.OPENAI_API_KEY) {
      return apiError(
        res,
        500,
        "OpenAI API key is missing. Check your server environment variables."
      );
    }

    if (!MODEL) {
      return apiError(
        res,
        500,
        "OPENAI_MODEL is missing from the server environment variables."
      );
    }

    const description = String(
      req.body?.description || ""
    ).trim();

    if (description.length < 15) {
      return apiError(
        res,
        400,
        "Please describe your dream destination in a little more detail."
      );
    }

    if (description.length > 1500) {
      return apiError(
        res,
        400,
        "Your description is too long. Please keep it under 1,500 characters."
      );
    }

    const response = await openai.responses.create({
      model: MODEL,

      instructions: `You are AURA, an expert travel curator.

Recommend ONE real, geographically verifiable destination that best matches the user's description.

CRITICAL RULES:
- Recommend a real, existing city, town, village, natural landmark or attraction.
- Never invent a place, attraction, country, region, or geographic detail.
- Prefer a well-known place with a dedicated Wikipedia article.
- The country and city/region must be accurate.
- If the user describes a type of scenery rather than a named place, choose a real location that genuinely matches it.
- Match score is an honest subjective fit from 0 to 100, not a factual statistic. Do not automatically use 100.
- Explain the match using details from the user's description.
- Do not claim current opening hours, prices, weather, safety conditions, or availability.
- Respond in English.
- Return a valid JSON object only, with no markdown.

Return exactly this JSON structure:

{
  "placeName": "Real city, town, village or named attraction",
  "city": "Real city or nearest city",
  "country": "Country",
  "region": "Region or state, or empty string",
  "matchScore": 92,
  "tagline": "A short elegant description",
  "why": "A personalised explanation of why this real destination matches the user's description. 3-5 sentences.",
  "bestTimeToVisit": "General best season or months, with cautious wording",
  "highlights": [
    "Real highlight 1",
    "Real highlight 2",
    "Real highlight 3"
  ],
  "searchQuery": "Exact real place name suitable for checking against Wikipedia"
}`,

      /*
        IMPORTANT FIX:
        JSON must appear in the actual input text.
        The instructions field alone does not satisfy
        the OpenAI JSON mode validation.
      */
      input: `
Please return a valid JSON object.

The response must be JSON and must follow
the exact structure specified in the instructions.

User's dream destination description:

${description}
`,

      text: {
        format: {
          type: "json_object"
        }
      }
    });

    if (!response.output_text) {
      throw new Error(
        "AURA received an empty destination recommendation."
      );
    }

    let recommendation;

    try {
      recommendation = JSON.parse(response.output_text);

    } catch (error) {
      console.error(
        "Dream Destination JSON parsing error:",
        response.output_text
      );

      throw new Error(
        "AURA returned an invalid destination recommendation. Please try again."
      );
    }

    const placeName = String(
      recommendation.placeName || ""
    ).trim();

    const city = String(
      recommendation.city || ""
    ).trim();

    const country = String(
      recommendation.country || ""
    ).trim();

    if (!placeName || !city || !country) {
      throw new Error(
        "AURA could not identify a complete real-world destination. Please try another description."
      );
    }

    console.log(
      `AURA Dream Destination recommendation: ${placeName}, ${city}, ${country}`
    );

    // Verify that the recommended place has a real Wikipedia article.
    const verified = await verifyDreamDestination(
      recommendation.searchQuery || placeName,
      city,
      country
    );

    if (!verified) {
      return apiError(
        res,
        404,
        "AURA could not verify that destination against a real reference article. Please try describing your dream place differently."
      );
    }

    const score = Math.max(
      0,
      Math.min(
        100,
        Math.round(Number(recommendation.matchScore) || 0)
      )
    );

    const highlights = Array.isArray(recommendation.highlights)
      ? recommendation.highlights
          .slice(0, 3)
          .map(item => String(item))
      : [];

    res.json({
      success: true,

      destination: {
        placeName: verified.verifiedName,
        city,
        country,

        region: String(
          recommendation.region || ""
        ),

        matchScore: score,

        tagline: String(
          recommendation.tagline || ""
        ),

        why: String(
          recommendation.why || ""
        ),

        bestTimeToVisit: String(
          recommendation.bestTimeToVisit || ""
        ),

        highlights,

        image: verified.image,
        imageSource: verified.source,
        imageArticle: verified.article,
        wikipediaDescription: verified.description
      }
    });

  } catch (error) {
    console.error(
      "AURA dream destination error:",
      error
    );

    let status = error.status || 500;

    let message =
      error.message ||
      "AURA could not find your dream destination. Please try again.";

    if (error.status === 401) {
      message =
        "The OpenAI API key was rejected. Check the key in your server environment variables.";

    } else if (error.status === 429) {
      message =
        "AURA is receiving too many requests or the API quota has been reached. Please try again later.";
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

  console.log(
    `Model: ${MODEL || "NOT CONFIGURED"}`
  );

  console.log(
    `Duffel: ${
      process.env.DUFFEL_ACCESS_TOKEN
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
