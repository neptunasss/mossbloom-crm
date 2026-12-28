const axios = require('axios');

const STORE_LIST = require('../../public/js/stores');

// Credentials come only from the environment: <PREFIX>_URL / _KEY / _SECRET
const stores = STORE_LIST.map(s => ({
  ...s,
  get url()    { return process.env[`${s.env}_URL`]; },
  get key()    { return process.env[`${s.env}_KEY`]; },
  get secret() { return process.env[`${s.env}_SECRET`]; },
}));

function normalizeUrl(raw) {
  // https only: an http address redirects and the API key is lost on the way
  const stripped = raw.trim().replace(/\/$/, '').replace(/^http:\/\//i, 'https://');
  return stripped.startsWith('http') ? stripped : `https://${stripped}`;
}

/** Read-only request to a shop's REST API. */
async function shopGet(store, path) {
  const res = await axios.get(`${normalizeUrl(store.url)}/wp-json/wc/v3/${path}`, {
    auth: { username: store.key, password: store.secret }, timeout: 30000,
  });
  return res.data;
}

async function fetchOrders(store, page = 1, perPage = 100) {
  const baseUrl = normalizeUrl(store.url);
  const apiUrl = `${baseUrl}/wp-json/wc/v3/orders`;
  console.log(`[WC] Fetching ${store.id} page ${page}: ${apiUrl}`);
  try {
    const res = await axios.get(apiUrl, {
      auth: { username: store.key, password: store.secret },
      params: { per_page: perPage, page, orderby: 'date', order: 'desc' },
      timeout: 30000,
    });
    if (!Array.isArray(res.data)) throw new Error(`${store.id}: the API did not return an order list`);
    console.log(`[WC] ${store.id} page ${page}: got ${res.data.length} orders`);
    return res.data;
  } catch (err) {
    console.error(`[WC] ${store.id} page ${page} FAILED: ${err.message}`);
    if (err.response) {
      console.error(`[WC] ${store.id} status=${err.response.status} body=`, JSON.stringify(err.response.data).slice(0, 500));
    }
    throw err;
  }
}

async function fetchAllStoreOrders(store) {
  const orders = [];
  let page = 1;

  // full history; the cap only guards against an API that never returns a short page
  while (page <= 500) {
    let batch;
    for (let attempt = 1; ; attempt++) {
      try { batch = await fetchOrders(store, page); break; }
      catch (err) {
        const status = err.response?.status;
        if (attempt >= 3 || (status && status < 500 && status !== 429)) throw err;
        await new Promise(r => setTimeout(r, attempt * 3000));
      }
    }
    orders.push(...batch);
    if (batch.length < 100) break;
    page++;
  }

  return orders;
}

module.exports = { stores, fetchAllStoreOrders, shopGet };
