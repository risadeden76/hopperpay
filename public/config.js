// HopperPay API base override.
// When this frontend is served from GitHub Pages (or any static host), API
// calls go to the live backend instead of the (nonexistent) same-origin API.
// When served from the backend itself, this just points at the same origin.
// Live backend: https://hopperpay-production.up.railway.app/ (Railway, devnet).
window.HOPPERPAY_API_BASE = 'https://hopperpay-production.up.railway.app';
