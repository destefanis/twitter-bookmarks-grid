const COORDS = {
  latitude: 68.2,
  longitude: 14.4,
  timezone: "Europe/Oslo",
};

const WEATHER_CODE_LABEL = {
  0: "Clear Sky",
  1: "Mainly Clear",
  2: "Partly Cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime Fog",
  51: "Light Drizzle",
  53: "Drizzle",
  55: "Dense Drizzle",
  56: "Freezing Drizzle",
  57: "Heavy Freezing Drizzle",
  61: "Light Rain",
  63: "Rain",
  65: "Heavy Rain",
  66: "Freezing Rain",
  67: "Heavy Freezing Rain",
  71: "Light Snow",
  73: "Snow",
  75: "Heavy Snow",
  77: "Snow Grains",
  80: "Rain Showers",
  81: "Heavy Showers",
  82: "Violent Showers",
  85: "Snow Showers",
  86: "Heavy Snow Showers",
  95: "Thunderstorm",
  96: "Storm with Hail",
  99: "Heavy Storm with Hail",
};

const temperatureEl = document.getElementById("temperature");
const conditionEl = document.getElementById("condition");
const highLowEl = document.getElementById("high-low");
const precipitationEl = document.getElementById("precipitation");
const localTimeEl = document.getElementById("local-time");
const refreshBtn = document.getElementById("refresh");
const unitToggleBtn = document.getElementById("unit-toggle");
const rainLayerEl = document.getElementById("rain-layer");

let useFahrenheit = false;
let weatherState = null;

const cToF = (celsius) => (celsius * 9) / 5 + 32;

const formatTemp = (celsiusValue) => {
  const value = useFahrenheit ? cToF(celsiusValue) : celsiusValue;
  const unit = useFahrenheit ? "°F" : "°C";
  return `${Math.round(value)}${unit}`;
};

const formatRain = (millimeterValue) => `${Number(millimeterValue || 0).toFixed(1)} mm`;

const updateClock = () => {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: COORDS.timezone,
    hour12: false,
  });
  localTimeEl.textContent = `Local time ${formatter.format(new Date())}`;
};

const renderWeather = () => {
  if (!weatherState) {
    return;
  }

  const { currentTemp, code, high, low, rain } = weatherState;
  temperatureEl.textContent = formatTemp(currentTemp);
  conditionEl.textContent = WEATHER_CODE_LABEL[code] || "Current Weather";
  highLowEl.textContent = `H ${formatTemp(high)} / L ${formatTemp(low)}`;
  precipitationEl.textContent = `Rain ${formatRain(rain)}`;
  unitToggleBtn.textContent = useFahrenheit ? "Switch to °C" : "Switch to °F";
};

const buildRain = () => {
  rainLayerEl.innerHTML = "";

  for (let i = 0; i < 60; i++) {
    const drop = document.createElement("span");
    drop.className = "drop";
    drop.style.left = `${Math.random() * 100}%`;
    drop.style.animationDuration = `${0.75 + Math.random() * 0.95}s`;
    drop.style.animationDelay = `${Math.random() * 1.1}s`;
    drop.style.opacity = `${0.2 + Math.random() * 0.45}`;
    drop.style.height = `${9 + Math.random() * 11}px`;
    rainLayerEl.appendChild(drop);
  }
};

const fetchWeather = async () => {
  refreshBtn.disabled = true;
  refreshBtn.textContent = "Refreshing...";

  try {
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", COORDS.latitude);
    url.searchParams.set("longitude", COORDS.longitude);
    url.searchParams.set("timezone", COORDS.timezone);
    url.searchParams.set("forecast_days", "1");
    url.searchParams.set("current", "temperature_2m,weather_code");
    url.searchParams.set("daily", "temperature_2m_max,temperature_2m_min,precipitation_sum");

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();
    weatherState = {
      currentTemp: data.current.temperature_2m,
      code: data.current.weather_code,
      high: data.daily.temperature_2m_max[0],
      low: data.daily.temperature_2m_min[0],
      rain: data.daily.precipitation_sum[0],
    };

    renderWeather();
  } catch (error) {
    conditionEl.textContent = "Data unavailable";
    precipitationEl.textContent = "Rain -- mm";
    temperatureEl.textContent = "--°";
    highLowEl.textContent = "H --° / L --°";
    console.error("Weather fetch failed:", error);
  } finally {
    refreshBtn.disabled = false;
    refreshBtn.textContent = "Refresh";
  }
};

refreshBtn.addEventListener("click", fetchWeather);

unitToggleBtn.addEventListener("click", () => {
  useFahrenheit = !useFahrenheit;
  renderWeather();
});

buildRain();
updateClock();
fetchWeather();
setInterval(updateClock, 30000);
