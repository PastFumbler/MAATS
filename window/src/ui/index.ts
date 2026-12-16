// The interface around the map: toolbars, strips, hover card, details panel.
// It talks to the rest of the window only through bus.ts and api.ts (and the
// Settings panel through net.ts's saveSettingsNow, to say "Saved" once the engine has).

import { initAdvisoryPanel } from "./advisorypanel";
import { initAdvisoryTint } from "./advisorytint";
import { initAlerts } from "./alerts";
import { initAreaNews } from "./areanews";
import { initBottomStrip } from "./bottomstrip";
import { initCameraPanel } from "./camerapanel";
import { initCameraGroups } from "./camgroups";
import { initCenterButton } from "./centerbutton";
import { initCreditsPanel } from "./creditspanel";
import { initDetails } from "./details";
import { initFilters } from "./filters";
import { initFavourites } from "./favourites";
import { initHoverCard } from "./hovercard";
import { initLayers } from "./layers";
import { initMapBar } from "./mapbar";
import { initMapsButton } from "./mapsbutton";
import { initMarketChart } from "./marketchart";
import { initMarkerGroups } from "./markergroups";
import { initNewsPanel } from "./newspanel";
import { initNewsTabs } from "./newstabs";
import { initNewsTopics } from "./newstopics";
import { initHazardFilters } from "./hazardfilters";
import { initHazardPanel } from "./hazardpanel";
import { initOutbreakPanel } from "./outbreakpanel";
import { initCountryPanel } from "./countrypanel";
import { initInfraPanel } from "./infrapanel";
import { initRacePanel } from "./racepanel";
import { initRibbon } from "./ribbon";
import { initSearch } from "./search";
import { initSettings } from "./settings";
import { initShortcuts } from "./shortcuts";
import { initTooltips } from "./tooltip";
import { initTopStrip } from "./topstrip";
import { initUpdate } from "./update";
import { initWhatsNew } from "./whatsnew";
import { initTour } from "./tour";
import { initWeather } from "./weather";
import { initWxCard } from "./wxcard";
import { initSpaceCard } from "./spacecard";
import { initSpacePanel } from "./spacepanel";

/** Called once by main.ts when the page has loaded. */
export function initUi(): void {
  initTooltips();
  initTopStrip();
  initSearch();
  initWeather();
  initLayers();
  initFilters();
  // The Favourites list (docs/ARCHITECTURE.md, "Favourites (part 1)"): beside the left toolbar, where the filter stands.
  initFavourites();
  initMapBar();
  initWxCard();
  initSpaceCard();
  initBottomStrip();
  initRibbon();
  initMarketChart();
  initCreditsPanel();
  initHoverCard();
  // The ring menu of a camera group (it opens where the hover card would).
  initCameraGroups();
  // The ring menu of a group of hazards and news close together: the same ring, after the cameras' in Tab order.
  initMarkerGroups();
  // The tabs first: the details and the news both tell them what they have to show.
  initNewsTabs();
  initDetails();
  initCameraPanel();
  // After the details: it tells them when a race is on show.
  initRacePanel();
  // After the details too: it tells them when a natural hazard's card is on show.
  initHazardPanel();
  // After the hazard form: the list hands its rows' cards to it (docs/ARCHITECTURE.md, "Disease outbreaks").
  initOutbreakPanel();
  initSpacePanel();
  initInfraPanel();
  initCountryPanel();
  initCenterButton();
  // The topics before the panels that show them: they start from the settings.
  initNewsTopics();
  initNewsPanel();
  // After the News panel: it lists what the button finds.
  initAreaNews();
  // After the tabs: the banner asks them whether the News tab is in front.
  initAlerts();
  // After the ship filter and the credits panel: Settings closes them when it opens.
  initSettings();
  // After Settings: its switch in Settings, Display is the panel's too.
  initAdvisoryPanel();
  // Its Map colours: the switch in the panel and in Settings, and the legend at the panel's top.
  initAdvisoryTint();
  // After Settings: its Hazards tab holds the folded filters, and the toolbar's Filter button opens it there.
  initHazardFilters();
  // After Settings: it opens the panel at the Map library.
  initMapsButton();
  // The update line of the top strip and the Updates part of Settings > About.
  initUpdate();
  // What's new: after the update line (it answers its buttons), before the tour (which comes first at a start).
  initWhatsNew();
  // Last of the panels: its ring goes round the others, and the toolbars follow the state before it does.
  initTour();
  initShortcuts();
}
