// Competitors the daily intel (index.js) and the research report (researchReport.js) cover.
// url = home page, pricingUrl = pricing page (optional), pages = extra pages to watch
// (kind 'pricing' uses the pricing text extractor). See pages.js for how changes are judged.
// rebaselined: ['main'|'pricing'] whose URL changed, so they start fresh (see pages.js).
// fetchPages: false = the site refuses automated visitors (HTTP 403); only news is checked
// daily, and the research report still reads it through web search.
module.exports = [
  {
    name: "Square Appointments",
    url: "https://squareup.com/ca/en/appointments",
    pricingUrl: "https://squareup.com/ca/en/appointments/pricing",
    rebaselined: ["pricing"], // was /ca/en/pricing until 2026-11-29
    pages: [
      { label: "AI Receptionist app (Square App Marketplace)", url: "https://squareup.com/ca/en/app-marketplace/app/ai-receptionist" },
    ],
    newsQuery: "Square Appointments barbershop salon",
  },
  {
    name: "Squire",
    url: "https://getsquire.com",
    pricingUrl: "https://getsquire.com/pricing",
    pages: [
      { label: "Squire Operator (AI front desk)", url: "https://getsquire.com/features/operator" },
    ],
    newsQuery: "Squire barbershop app",
  },
  {
    name: "Booksy",
    url: "https://biz.booksy.com",
    pricingUrl: "https://biz.booksy.com/pricing",
    rebaselined: ["main", "pricing"], // both were booksy.com/en-ca/ (the customer site) until 2026-11-29
    pages: [
      { label: "Features and fees", url: "https://biz.booksy.com/pricing-plans", kind: "pricing" },
      { label: "AI Receptionist (beta)", url: "https://biz.booksy.com/en-us/features/ai-receptionist-beta" },
    ],
    newsQuery: "Booksy barbershop Canada",
  },
  {
    name: "SkipCalls",
    url: "https://skipcalls.com",
    pages: [
      { label: "SkipCalls for Square", url: "https://skipcalls.com/integrations/square" },
    ],
    newsQuery: "SkipCalls AI receptionist",
  },
  {
    name: "Setmore",
    url: "https://www.setmore.com",
    pricingUrl: "https://www.setmore.com/pricing",
    newsQuery: "Setmore appointment scheduling",
  },
  {
    name: "Resurva",
    url: "https://resurva.com",
    pricingUrl: "https://resurva.com/pricing/",
    pages: [
      { label: "Text add-on (All Text Everything)", url: "https://resurva.com/all-text-everything/" },
    ],
    fetchPages: false, // 403 to automated visitors (checked 2026-11-29)
    newsQuery: "Resurva barbershop booking",
  },
  {
    name: "DashBooking",
    url: "https://www.dashbooking.com/business",
    pricingUrl: "https://landing.dashbooking.com/fr",
    newsQuery: "DashBooking salon",
  },
  { name: "Fresha", url: "https://www.fresha.com", pricingUrl: "https://www.fresha.com/pricing", newsQuery: "Fresha salon booking" },
  { name: "Vagaro", url: "https://www.vagaro.com/en-ca/pro", pricingUrl: "https://www.vagaro.com/en-ca/pro/pricing", newsQuery: "Vagaro salon software" },
  { name: "Aura Salonware", url: "https://aurasalonware.com", pricingUrl: "https://aurasalonware.com/scheduling-software-for-salons/", newsQuery: "Aura Salonware salon scheduling" },
  { name: "Barberly", url: "https://www.barberly.com", pricingUrl: "https://www.barberly.com/pricing", newsQuery: "Barberly barbershop app" },
  { name: "Boulevard", url: "https://www.joinblvd.com", pricingUrl: "https://www.joinblvd.com/barbershop-software/barber-booking-app", newsQuery: "Boulevard salon software" },
  { name: "Mangomint", url: "https://www.mangomint.com", pricingUrl: "https://www.mangomint.com/pricing", newsQuery: "Mangomint salon software" },
  { name: "Mindbody", url: "https://www.mindbodyonline.com", pricingUrl: "https://www.mindbodyonline.com/business/beauty/barbershop-software", newsQuery: "Mindbody barbershop beauty software" },
];
