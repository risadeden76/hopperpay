// HopperPay API base override.
// Empty = same origin (this prototype serves frontend + API from one process,
// so /api/quote hits the local CoinGecko-backed server). For static hosting
// (GitHub Pages), set this to the deployed backend origin instead.
window.HOPPERPAY_API_BASE = '';
