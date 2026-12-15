// Top strip: the weather of the area in view. The engine works it out (the
// average of a few points across the view, or the middle point alone when the
// view is too wide for an average to mean anything) and this only shows it.

import { bus } from "../bus";
import { weatherIsStale, windArrowDegrees } from "../camlogic";
import { course, NO_VALUE, temperature, windSpeed } from "./format";
import { byId, watch } from "./kit";
import { setTip } from "./tooltip";

const SCOPE_WORDS = { view: "average in view", centre: "at centre" } as const;
/** How often the readout checks whether what it shows has grown old. */
const CHECK_MS = 30 * 1000;

const utcTime = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "UTC" });
/** The weather under the pointer (wxhere.ts), told in the readout's tip while Weather is on. */
const HERE_TIP = " Leave the mouse still over the map to see the weather at that spot.";

export function initWeather(): void {
  const box = byId("weather");
  const temp = byId("weather-temp");
  const wind = byId("weather-wind");
  const arrow = byId("weather-arrow");
  const speed = byId("weather-speed");
  const text = byId("weather-text");
  const scope = byId("weather-scope");

  function render(): void {
    const state = bus.latest("state");
    const on = state?.layers.weather === true;
    const units = state?.settings.units ?? "metric";
    const weather = on ? bus.latest("weather") ?? null : null;
    const known = weather !== null && weather.temp_c !== null;
    const stale = known && weatherIsStale(weather.at, Date.now() / 1000);

    box.classList.toggle("is-on", known && !stale);
    box.classList.toggle("is-stale", stale);
    // The middle point only: said in the strip at every width (see styles.css).
    box.classList.toggle("is-centre", known && weather.scope === "centre");
    temp.textContent = known ? temperature(weather.temp_c!, units) : NO_VALUE;

    const windKnown = known && weather.wind_kmh !== null;
    wind.hidden = !windKnown;
    if (windKnown) {
      speed.textContent = windSpeed(weather.wind_kmh!, units);
      arrow.toggleAttribute("hidden", weather.wind_deg === null);
      if (weather.wind_deg !== null) arrow.style.transform = `rotate(${windArrowDegrees(weather.wind_deg)}deg)`;
    }
    text.textContent = known ? weather.text ?? "" : "";
    text.hidden = text.textContent === "";
    scope.textContent = known ? SCOPE_WORDS[weather.scope] ?? "" : "";
    scope.hidden = scope.textContent === "";

    let tip = "Weather is off. Switch it on at the left, or press W.";
    if (on && !known) tip = `Waiting for the weather of the area in view.${HERE_TIP}`;
    if (known) {
      const where = weather.scope === "centre"
        ? "The weather at the middle of the map: the view is too wide for an average to mean anything."
        : `The average of ${weather.points} points across the area in view.`;
      const from = weather.wind_deg === null ? "" : ` Wind from ${course(weather.wind_deg)}.`;
      const when = weather.at === null ? "" : ` Read at ${utcTime.format(new Date(weather.at * 1000))} UTC`
        + (stale ? ", which is a while ago." : ".");
      tip = `${where}${from}${when}${HERE_TIP} Weather data by Open-Meteo.com.`;
    }
    if (box.dataset.tip !== tip) setTip(box, tip);
  }

  watch("state", render);
  watch("weather", render);
  window.setInterval(render, CHECK_MS);
  render();
}
