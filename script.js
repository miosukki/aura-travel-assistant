/* =====================================================
   AURA — FRONTEND
   AI travel plan + Duffel flight comparison
===================================================== */

const API_BASE = "http://localhost:3000";

const countries = [
  "Afghanistan","Albania","Algeria","Andorra","Angola","Antigua and Barbuda","Argentina","Armenia","Australia","Austria",
  "Azerbaijan","Bahamas","Bahrain","Bangladesh","Barbados","Belarus","Belgium","Belize","Benin","Bhutan","Bolivia",
  "Bosnia and Herzegovina","Botswana","Brazil","Brunei","Bulgaria","Burkina Faso","Burundi","Cambodia","Cameroon","Canada",
  "Cape Verde","Central African Republic","Chad","Chile","China","Colombia","Comoros","Costa Rica","Croatia","Cuba","Cyprus",
  "Czechia","Democratic Republic of the Congo","Denmark","Djibouti","Dominica","Dominican Republic","Ecuador","Egypt",
  "El Salvador","Equatorial Guinea","Eritrea","Estonia","Eswatini","Ethiopia","Fiji","Finland","France","Gabon","Gambia",
  "Georgia","Germany","Ghana","Greece","Grenada","Guatemala","Guinea","Guinea-Bissau","Guyana","Haiti","Honduras","Hungary",
  "Iceland","India","Indonesia","Iran","Iraq","Ireland","Israel","Italy","Jamaica","Japan","Jordan","Kazakhstan","Kenya",
  "Kiribati","Kuwait","Kyrgyzstan","Laos","Latvia","Lebanon","Lesotho","Liberia","Libya","Liechtenstein","Lithuania",
  "Luxembourg","Madagascar","Malawi","Malaysia","Maldives","Mali","Malta","Marshall Islands","Mauritania","Mauritius",
  "Mexico","Micronesia","Moldova","Monaco","Mongolia","Montenegro","Morocco","Mozambique","Myanmar","Namibia","Nauru",
  "Nepal","Netherlands","New Zealand","Nicaragua","Niger","Nigeria","North Korea","North Macedonia","Norway","Oman",
  "Pakistan","Palau","Palestine","Panama","Papua New Guinea","Paraguay","Peru","Philippines","Poland","Portugal","Qatar",
  "Republic of the Congo","Romania","Russia","Rwanda","Saint Kitts and Nevis","Saint Lucia","Saint Vincent and the Grenadines",
  "Samoa","San Marino","Sao Tome and Principe","Saudi Arabia","Senegal","Serbia","Seychelles","Sierra Leone","Singapore",
  "Slovakia","Slovenia","Solomon Islands","Somalia","South Africa","South Korea","South Sudan","Spain","Sri Lanka","Sudan",
  "Suriname","Sweden","Switzerland","Syria","Taiwan","Tajikistan","Tanzania","Thailand","Timor-Leste","Togo","Tonga",
  "Trinidad and Tobago","Tunisia","Turkey","Turkmenistan","Tuvalu","Uganda","Ukraine","United Arab Emirates","United Kingdom",
  "United States","Uruguay","Uzbekistan","Vanuatu","Vatican City","Venezuela","Vietnam","Yemen","Zambia","Zimbabwe"
];

const $ = id => document.getElementById(id);

const countryOptions = $("countryOptions");
const originCountryInput = $("originCountry");
const destinationCountryInput = $("destinationCountry");
const minBudgetInput = $("minBudget");
const maxBudgetInput = $("maxBudget");
const result = $("tripResult");
const flightResult = $("flightResult");
const generateButton = $("generateButton");
const flightSearchButton = $("flightSearchButton");

let selectedOriginPlace = null;
let selectedDestinationPlace = null;
let latestFlightOffers = [];
let latestFlightData = null;

/* ------------------ HELPERS ------------------ */

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function safeHttpUrl(value) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : "#";
  } catch {
    return "#";
  }
}

function money(value, currency = "USD") {
  const number = Number(value);

  if (!Number.isFinite(number)) return "Not available";

  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
      maximumFractionDigits: 2
    }).format(number);
  } catch {
    return `${currency} ${number.toFixed(2)}`;
  }
}

function initialiseCountries() {
  if (!countryOptions) return;

  countryOptions.innerHTML = countries
    .map(country => `<option value="${escapeHTML(country)}"></option>`)
    .join("");
}

initialiseCountries();

function localDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

const today = localDateString();

$("departureDate").min = today;
$("returnDate").min = today;

$("departureDate").addEventListener("change", () => {
  $("returnDate").min = $("departureDate").value || today;

  if (
    $("returnDate").value &&
    $("returnDate").value <= $("departureDate").value
  ) {
    $("returnDate").value = "";
  }
});

/* ------------------ BUDGET SLIDER ------------------ */

function updateBudgetSlider(changed) {
  let min = Number(minBudgetInput.value);
  let max = Number(maxBudgetInput.value);
  const step = Number(minBudgetInput.step) || 100;

  if (min >= max) {
    if (changed === "min") {
      min = max - step;
      minBudgetInput.value = String(min);
    } else {
      max = min + step;
      maxBudgetInput.value = String(max);
    }
  }

  const low = Number(minBudgetInput.min);
  const high = Number(minBudgetInput.max);

  const left = ((min - low) / (high - low)) * 100;
  const width = ((max - min) / (high - low)) * 100;

  $("minBudgetValue").textContent = money(min);
  $("maxBudgetValue").textContent = money(max);

  $("selectedBudget").textContent =
    `${money(min)} – ${money(max)}`;

  $("rangeSelected").style.left = `${left}%`;
  $("rangeSelected").style.width = `${width}%`;
}

minBudgetInput.addEventListener("input", () => updateBudgetSlider("min"));
maxBudgetInput.addEventListener("input", () => updateBudgetSlider("max"));

updateBudgetSlider();

/* ------------------ DATE MODE ------------------ */

function selectedDateMode() {
  return document.querySelector(
    'input[name="dateMode"]:checked'
  )?.value || "specific";
}

function updateDateMode() {
  const flexible = selectedDateMode() === "flexible";

  $("specificDates").hidden = flexible;
  $("flexibleDates").hidden = !flexible;

  flightSearchButton.disabled = flexible;

  flightSearchButton.title = flexible
    ? "Choose Specific dates to search for flights."
    : "";
}

document.querySelectorAll('input[name="dateMode"]').forEach(input => {
  input.addEventListener("change", updateDateMode);
});

updateDateMode();

/* ------------------ FORM VALIDATION ------------------ */

function validateCountriesAndBudget() {
  const origin = countries.find(
    country =>
      country.toLowerCase() ===
      originCountryInput.value.trim().toLowerCase()
  );

  const destination = countries.find(
    country =>
      country.toLowerCase() ===
      destinationCountryInput.value.trim().toLowerCase()
  );

  if (!origin || !destination) {
    throw new Error(
      "Please choose valid departure and destination countries from the suggestions."
    );
  }

  if (origin === destination) {
    throw new Error(
      "Departure and destination countries must be different."
    );
  }

  const minBudget = Number(minBudgetInput.value);
  const maxBudget = Number(maxBudgetInput.value);

  if (
    !Number.isInteger(minBudget) ||
    !Number.isInteger(maxBudget) ||
    minBudget < 300 ||
    maxBudget > 20000 ||
    minBudget >= maxBudget
  ) {
    throw new Error(
      "Please choose a valid budget range between $300 and $20,000."
    );
  }

  const travellers = Number($("travellers").value);

  if (
    !Number.isInteger(travellers) ||
    travellers < 1 ||
    travellers > 8
  ) {
    throw new Error("Choose between 1 and 8 travellers.");
  }

  const experience = $("experience").value;

  if (!experience) {
    throw new Error(
      "Please choose your preferred travel experience."
    );
  }

  const dateMode = selectedDateMode();
  const dates = { mode: dateMode };

  if (dateMode === "specific") {
    const departure = $("departureDate").value;
    const returning = $("returnDate").value;

    if (!departure || !returning) {
      throw new Error(
        "Please select both departure and return dates."
      );
    }

    if (departure < today) {
      throw new Error("Departure date cannot be in the past.");
    }

    if (returning <= departure) {
      throw new Error(
        "Return date must be after departure date."
      );
    }

    dates.departure = departure;
    dates.return = returning;
  } else {
    dates.durationDays = Number($("duration").value);
  }

  return {
    departureCountry: origin,
    destinationCountry: destination,

    totalBudgetUSD: {
      minimum: minBudget,
      maximum: maxBudget
    },

    travellers,
    experience,
    dates
  };
}

/* ------------------ API HELPERS ------------------ */

async function requestJSON(url, options = {}) {
  const response = await fetch(url, options);
  const payload = await response.json().catch(() => ({}));

  if (!response.ok || payload.success === false) {
    throw new Error(
      payload.error || `Request failed (${response.status}).`
    );
  }

  return payload;
}

function setButtonLoading(button, loading, text) {
  button.disabled = loading;

  button.innerHTML = loading
    ? `<span>${escapeHTML(text)}</span><span class="button-spinner"></span>`
    : button.dataset.original;
}

generateButton.dataset.original = generateButton.innerHTML;
flightSearchButton.dataset.original = flightSearchButton.innerHTML;

function showError(container, title, message) {
  container.innerHTML = `
    <div class="recommendation-error">
      <h3>${escapeHTML(title)}</h3>
      <p>${escapeHTML(message)}</p>
    </div>`;
}

/* ------------------ COST BREAKDOWN ------------------ */

function renderCostBreakdown(costs) {
  if (!costs) return "";

  const currency = costs.currency || "USD";

  const labels = [
    ["Flights", costs.flights],
    ["Accommodation", costs.accommodation],
    ["Food", costs.food],
    ["Local transport", costs.transport],
    ["Activities", costs.activities]
  ];

  return `
    <section class="result-panel">
      <div class="result-section-heading">
        <span class="eyebrow">TRIP ESTIMATE</span>
        <h3>Estimated cost breakdown</h3>
      </div>

      <div class="cost-grid">
        ${labels.map(([label, amount]) => `
          <div class="cost-item">
            <span>${label}</span>
            <strong>${money(amount, currency)}</strong>
          </div>
        `).join("")}
      </div>

      <div class="cost-total">
        <span>Estimated total for the whole group</span>
        <strong>${money(costs.total, currency)}</strong>
      </div>

      ${costs.explanation
        ? `<p class="muted-copy">${escapeHTML(costs.explanation)}</p>`
        : ""}
    </section>`;
}

/* ------------------ ACCOMMODATION ------------------ */

function renderAccommodation(advice) {
  if (!advice) return "";

  const areas = Array.isArray(advice.suggestedAreas)
    ? advice.suggestedAreas
    : [];

  const hotels = Array.isArray(advice.hotelSuggestions)
    ? advice.hotelSuggestions
    : [];

  return `
    <section class="result-panel">
      <div class="result-section-heading">
        <span class="eyebrow">WHERE TO STAY</span>
        <h3>Accommodation ideas</h3>
      </div>

      ${areas.length ? `
        <h4 class="subheading">Recommended areas</h4>
        <div class="advice-grid">
          ${areas.map(area => `
            <article class="advice-card">
              <h4>${escapeHTML(area.name)}</h4>
              <p>${escapeHTML(area.description)}</p>
            </article>
          `).join("")}
        </div>
      ` : ""}

      ${hotels.length ? `
        <h4 class="subheading">Hotel suggestions</h4>
        <div class="advice-grid">
          ${hotels.map(hotel => `
            <article class="advice-card">
              <h4>${escapeHTML(hotel.name)}</h4>
              <p class="place-location">${escapeHTML(hotel.location)}</p>
              <p>${escapeHTML(hotel.description)}</p>
              <strong class="hotel-price">
                ${money(hotel.estimatedTotal, "USD")} estimated total
              </strong>
            </article>
          `).join("")}
        </div>
      ` : ""}

      ${advice.note
        ? `<p class="muted-copy">${escapeHTML(advice.note)}</p>`
        : ""}
    </section>`;
}

/* ------------------ DESTINATION CARDS ------------------ */

function renderRecommendations(data, trip) {
  const recommendations = Array.isArray(data.recommendations)
    ? data.recommendations
    : [];

  const cards = recommendations.map((place, index) => {
    const imageUrl = safeHttpUrl(place.image);

    const image = place.image && imageUrl !== "#"
      ? `
        <img class="place-image"
          src="${escapeHTML(imageUrl)}"
          alt="${escapeHTML(place.name)}"
          loading="lazy"
          onerror="this.style.display='none';this.nextElementSibling.hidden=false">
        <div class="place-image-placeholder" hidden>Photo unavailable</div>
      `
      : `<div class="place-image-placeholder">Photo unavailable</div>`;

    const mapUrl = safeHttpUrl(
      place.mapUrl ||
      `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
        `${place.name} ${trip.destinationCountry}`
      )}`
    );

    return `
      <article class="place-card">
        <div class="place-image-container">
          ${image}
          <span class="place-number">${index + 1}</span>
        </div>

        <div class="place-content">
          <p class="place-location">
            ${escapeHTML(place.location || trip.destinationCountry)},
            ${escapeHTML(trip.destinationCountry)}
          </p>

          <h3>${escapeHTML(place.name)}</h3>
          <p class="place-description">${escapeHTML(place.description)}</p>

          ${place.budgetTip ? `
            <div class="place-budget">
              <strong>Budget tip</strong>
              <p>${escapeHTML(place.budgetTip)}</p>
            </div>
          ` : ""}

          <a class="map-link" href="${mapUrl}" target="_blank" rel="noopener noreferrer">
            Explore on Google Maps →
          </a>
        </div>
      </article>`;
  }).join("");

  const travelAdvice = Array.isArray(data.travelAdvice)
    ? data.travelAdvice
    : [];

  result.innerHTML = `
    <section class="recommendations">
      <div class="recommendations-heading">
        <span class="eyebrow">YOUR PERSONAL TRAVEL GUIDE</span>
        <h2>Your AURA travel plan</h2>

        <p class="recommendation-introduction">
          ${escapeHTML(data.introduction || "Here are some ideas for your next adventure.")}
        </p>

        ${data.budgetStatus
          ? `<p class="budget-status">${escapeHTML(data.budgetStatus)}</p>`
          : ""}
      </div>

      <div class="trip-summary">
        <span><strong>From:</strong> ${escapeHTML(trip.departureCountry)}</span>
        <span><strong>To:</strong> ${escapeHTML(trip.destinationCountry)}</span>
        <span><strong>Budget:</strong>
          ${money(trip.totalBudgetUSD.minimum)} – ${money(trip.totalBudgetUSD.maximum)}
        </span>
        <span><strong>Travellers:</strong> ${trip.travellers}</span>
        <span><strong>Duration:</strong>
          ${data.trip?.durationDays ||
            (trip.dates.mode === "flexible"
              ? trip.dates.durationDays
              : "As selected")} days
        </span>
      </div>

      ${renderCostBreakdown(data.costBreakdown)}
      ${renderAccommodation(data.accommodationAdvice)}

      <section class="result-panel">
        <div class="result-section-heading">
          <span class="eyebrow">EXPLORE</span>
          <h3>Places worth visiting</h3>
        </div>
        <div class="places-grid">${cards}</div>
      </section>

      ${travelAdvice.length ? `
        <section class="result-panel">
          <div class="result-section-heading">
            <span class="eyebrow">LOCAL KNOW-HOW</span>
            <h3>Travel advice</h3>
          </div>
          <ul class="travel-advice">
            ${travelAdvice.map(item => `<li>${escapeHTML(item)}</li>`).join("")}
          </ul>
        </section>
      ` : ""}

      <p class="travel-ending">Have an amazing adventure with AURA!</p>
    </section>`;
}

/* ------------------ AI TRIP GENERATION ------------------ */

generateButton.addEventListener("click", async () => {
  try {
    const trip = validateCountriesAndBudget();

    result.innerHTML = `
      <div class="loading-message">
        <h3>AURA is planning your adventure...</h3>
        <p>Preparing destination ideas, accommodation advice and a complete budget estimate.</p>
      </div>`;

    setButtonLoading(
      generateButton,
      true,
      "Planning your adventure..."
    );

    const data = await requestJSON(`${API_BASE}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(trip)
    });

    renderRecommendations(data, trip);

    result.scrollIntoView({
      behavior: "smooth",
      block: "start"
    });

  } catch (error) {
    console.error("AURA planning error:", error);

    showError(
      result,
      "Unable to generate your travel plan",
      error.message
    );

  } finally {
    setButtonLoading(generateButton, false);
  }
});

/* ------------------ DUFFEL AUTOCOMPLETE ------------------ */

function setupPlaceAutocomplete(inputId, suggestionsId, which) {
  const input = $(inputId);
  const box = $(suggestionsId);

  let timer = null;
  let controller = null;
  let activeItems = [];

  function close() {
    box.innerHTML = "";
    box.classList.remove("visible");
    input.setAttribute("aria-expanded", "false");
  }

  function choose(place) {
    if (which === "origin") {
      selectedOriginPlace = place;
    } else {
      selectedDestinationPlace = place;
    }

    input.value = place.label;
    input.dataset.placeCode =
      place.iataCode || place.cityCode || "";

    close();
  }

  input.addEventListener("input", () => {
    if (which === "origin") {
      selectedOriginPlace = null;
    } else {
      selectedDestinationPlace = null;
    }

    delete input.dataset.placeCode;
    clearTimeout(timer);

    const query = input.value.trim();

    if (query.length < 2) {
      close();
      return;
    }

    timer = setTimeout(async () => {
      if (controller) controller.abort();

      controller = new AbortController();

      box.innerHTML = `
        <div class="suggestion-message">
          Searching places...
        </div>`;

      box.classList.add("visible");
      input.setAttribute("aria-expanded", "true");

      try {
        const data = await requestJSON(
          `${API_BASE}/api/places?query=${encodeURIComponent(query)}`,
          { signal: controller.signal }
        );

        activeItems = Array.isArray(data.places)
          ? data.places
          : [];

        if (!activeItems.length) {
          box.innerHTML = `
            <div class="suggestion-message">
              No matching airports or cities found.
            </div>`;

          return;
        }

        box.innerHTML = activeItems.map((place, index) => `
          <button type="button"
            class="suggestion-option"
            role="option"
            data-index="${index}">

            <span>
              <strong>${escapeHTML(place.name)}</strong>
              <small>
                ${escapeHTML(place.cityName || "")}
                ${place.countryCode
                  ? ` · ${escapeHTML(place.countryCode)}`
                  : ""}
              </small>
            </span>

            <b>${escapeHTML(
              place.iataCode || place.cityCode || ""
            )}</b>
          </button>
        `).join("");

        box.querySelectorAll(".suggestion-option")
          .forEach(button => {
            button.addEventListener("click", () => {
              choose(
                activeItems[Number(button.dataset.index)]
              );
            });
          });

      } catch (error) {
        if (error.name !== "AbortError") {
          box.innerHTML = `
            <div class="suggestion-message error-text">
              ${escapeHTML(error.message)}
            </div>`;
        }
      }
    }, 350);
  });

  input.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      close();
    }

    if (event.key === "Enter") {
      const first = box.querySelector(".suggestion-option");

      if (first) {
        event.preventDefault();
        first.click();
      }
    }
  });

  document.addEventListener("click", event => {
    if (
      !box.contains(event.target) &&
      event.target !== input
    ) {
      close();
    }
  });
}

setupPlaceAutocomplete(
  "flightOrigin",
  "originSuggestions",
  "origin"
);

setupPlaceAutocomplete(
  "flightDestination",
  "destinationSuggestions",
  "destination"
);

/* ------------------ FLIGHT FORMATTING ------------------ */

function formatDateTime(value) {
  if (!value) return "Time not provided";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(date);
}

function flightDurationMinutes(value) {
  if (!value || typeof value !== "string") {
    return Number.MAX_SAFE_INTEGER;
  }

  const match = value.match(
    /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?/
  );

  if (!match) {
    return Number.MAX_SAFE_INTEGER;
  }

  return (
    Number(match[1] || 0) * 1440 +
    Number(match[2] || 0) * 60 +
    Number(match[3] || 0)
  );
}

function getOfferStops(offer) {
  return Math.max(
    0,
    ...(offer.slices || []).map(slice => {
      if (Number.isFinite(Number(slice.stops))) {
        return Number(slice.stops);
      }

      return Math.max(
        0,
        (slice.segments || []).length - 1
      );
    })
  );
}

/* ------------------ FLIGHT RESULTS ------------------ */

function renderFlightOffers(data) {
  latestFlightData = data;

  latestFlightOffers = Array.isArray(data.offers)
    ? data.offers
    : [];

  const modeNotice = data.mode === "test"
    ? `
      <div class="test-mode-notice">
        <strong>Duffel Test Mode</strong>
        <p>
          These are test-mode results for development.
          They are not confirmed bookable tickets and must
          not be treated as live market prices.
        </p>
      </div>`
    : `
      <div class="live-mode-notice">
        Live search results. Prices and availability can
        change before booking.
      </div>`;

  const sortMode = $("flightSort")?.value || "price";
  const stopsMode = $("flightStops")?.value || "all";

  let offers = [...latestFlightOffers];

  // Apply stop filter.
  if (stopsMode !== "all") {
    offers = offers.filter(offer => {
      const stops = getOfferStops(offer);

      if (stopsMode === "0") return stops === 0;
      if (stopsMode === "1") return stops === 1;

      return stops >= 2;
    });
  }

  // Sort offers.
  offers.sort((a, b) => {
    if (sortMode === "duration") {
      const aDuration = (a.slices || []).reduce(
        (sum, slice) =>
          sum + flightDurationMinutes(slice.duration),
        0
      );

      const bDuration = (b.slices || []).reduce(
        (sum, slice) =>
          sum + flightDurationMinutes(slice.duration),
        0
      );

      return (
        aDuration - bDuration ||
        Number(a.price) - Number(b.price)
      );
    }

    return Number(a.price) - Number(b.price);
  });

  const toolbar = $("flightToolbar");

  if (toolbar) {
    toolbar.hidden = latestFlightOffers.length === 0;
  }

  const count = $("flightResultCount");

  if (count) {
    count.textContent =
      `${offers.length} of ${latestFlightOffers.length} flight options`;
  }

  const cards = offers.map((offer, index) => {
    const outbound = offer.slices?.[0];
    const inbound = offer.slices?.[1];

    const outboundFirst = outbound?.segments?.[0];

    const outboundLast =
      outbound?.segments?.[outbound.segments.length - 1];

    const inboundFirst = inbound?.segments?.[0];

    const inboundLast =
      inbound?.segments?.[inbound.segments.length - 1];

    function routeLine(label, slice, first, last) {
      if (!slice) return "";

      return `
        <div class="flight-direction-label">
          ${label}
        </div>

        <div class="flight-leg">
          <div>
            <strong>
              ${escapeHTML(
                first?.origin?.code ||
                slice.origin ||
                "—"
              )}
            </strong>

            <small>
              ${escapeHTML(
                formatDateTime(first?.departingAt)
              )}
            </small>

            <small>
              ${escapeHTML(
                first?.origin?.city ||
                first?.origin?.name ||
                ""
              )}
            </small>
          </div>

          <div class="flight-route-line">
            <span>
              ${slice.stops === 0
                ? "Direct"
                : `${slice.stops} stop(s)`}
            </span>

            <i></i>

            <small>
              ${escapeHTML(
                slice.duration || "Duration unavailable"
              )}
            </small>
          </div>

          <div>
            <strong>
              ${escapeHTML(
                last?.destination?.code ||
                slice.destination ||
                "—"
              )}
            </strong>

            <small>
              ${escapeHTML(
                formatDateTime(last?.arrivingAt)
              )}
            </small>

            <small>
              ${escapeHTML(
                last?.destination?.city ||
                last?.destination?.name ||
                ""
              )}
            </small>
          </div>
        </div>`;
    }

    const airlines =
      (offer.airlines || []).join(", ") ||
      "Airline details unavailable";

    const totalPrice = money(
      offer.price,
      offer.currency || data.currency || "USD"
    );

    return `
      <article class="flight-card">
        <div class="flight-card-top">
          <div>
            <span class="flight-index">
              OPTION ${index + 1}
            </span>

            <h4>${escapeHTML(airlines)}</h4>

            <small class="flight-total-label">
              Round trip ·
              ${offer.passengerCount ||
                data.search?.travellers ||
                ""} passenger(s)
            </small>
          </div>

          <div class="flight-price-block">
            <strong class="flight-price">
              ${totalPrice}
            </strong>
            <small>Total price</small>
          </div>
        </div>

        ${routeLine(
          "OUTBOUND",
          outbound,
          outboundFirst,
          outboundLast
        )}

        ${routeLine(
          "RETURN",
          inbound,
          inboundFirst,
          inboundLast
        )}

        <div class="flight-card-bottom">
          <span>
            ${getOfferStops(offer) === 0
              ? "Non-stop itinerary"
              : `${getOfferStops(offer)} stop(s) on the longest leg`}
          </span>

          <span>
            ${offer.conditions?.refundable === true
              ? "Refundable"
              : offer.conditions?.refundable === false
                ? "Non-refundable"
                : "Fare conditions vary"}
          </span>
        </div>
      </article>`;
  }).join("");

  flightResult.innerHTML = `
    ${modeNotice}

    ${cards || `
      <div class="empty-flights">
        <h4>
          ${latestFlightOffers.length
            ? "No flights match these filters"
            : "No flight offers returned"}
        </h4>

        <p>
          ${latestFlightOffers.length
            ? "Try changing the stops filter to see more options."
            : escapeHTML(
                data.message ||
                "Try another date or nearby airport."
              )}
        </p>
      </div>
    `}`;
}

/* ------------------ SORT AND FILTER EVENTS ------------------ */

$("flightSort")?.addEventListener("change", () => {
  if (latestFlightData) {
    renderFlightOffers(latestFlightData);
  }
});

$("flightStops")?.addEventListener("change", () => {
  if (latestFlightData) {
    renderFlightOffers(latestFlightData);
  }
});

/* ------------------ FLIGHT SEARCH REQUEST ------------------ */

flightSearchButton.addEventListener("click", async () => {
  try {
    if (selectedDateMode() !== "specific") {
      throw new Error(
        "Choose Specific dates to search for flights."
      );
    }

    if (
      !selectedOriginPlace ||
      !selectedDestinationPlace
    ) {
      throw new Error(
        "Select both departure and arrival places from the Duffel suggestion list."
      );
    }

    const origin =
      selectedOriginPlace.iataCode ||
      selectedOriginPlace.cityCode;

    const destination =
      selectedDestinationPlace.iataCode ||
      selectedDestinationPlace.cityCode;

    if (!origin || !destination) {
      throw new Error(
        "The selected place does not have a usable IATA airport or city code. Choose an airport suggestion instead."
      );
    }

    if (origin === destination) {
      throw new Error(
        "Departure and arrival places must be different."
      );
    }

    const departureDate = $("departureDate").value;
    const returnDate = $("returnDate").value;

    if (
      !departureDate ||
      !returnDate ||
      departureDate < today ||
      returnDate <= departureDate
    ) {
      throw new Error(
        "Choose valid future departure and return dates before searching."
      );
    }

    const travellers = Number($("travellers").value);

    setButtonLoading(
      flightSearchButton,
      true,
      "Searching Duffel..."
    );

    if ($("flightToolbar")) {
      $("flightToolbar").hidden = true;
    }

    latestFlightData = null;
    latestFlightOffers = [];

    flightResult.innerHTML = `
      <div class="loading-message">
        <h3>Searching flight options...</h3>
        <p>
          Checking the selected route and dates with Duffel.
        </p>
      </div>`;

    const data = await requestJSON(
      `${API_BASE}/api/flights`,
      {
        method: "POST",

        headers: {
          "Content-Type": "application/json"
        },

        body: JSON.stringify({
          origin,
          destination,
          departureDate,
          returnDate,
          travellers,
          cabinClass: $("cabinClass").value
        })
      }
    );

    renderFlightOffers(data);

    flightResult.scrollIntoView({
      behavior: "smooth",
      block: "nearest"
    });

  } catch (error) {
    console.error("AURA flight search error:", error);

    showError(
      flightResult,
      "Flight search was not completed",
      error.message
    );

  } finally {
    setButtonLoading(flightSearchButton, false);
  }
});

/* ------------------ SERVER STATUS ------------------ */

fetch(`${API_BASE}/api/status`)
  .then(response => {
    if (!response.ok) {
      throw new Error("Server offline");
    }

    return response.json();
  })
  .then(status => {
    console.info("AURA server connected:", status);
  })
  .catch(() => {
    console.warn(
      "AURA server is not running. Start it with npm.cmd start."
    );
  });
