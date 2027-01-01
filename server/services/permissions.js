'use strict';

// Who may do what. Checked on the server for every signed-in request; anything
// not listed for a role is refused.
const ROLES = {
  owner: 'Savininkas', manager: 'Vadovas', production: 'Gamybos darbuotojas', support: 'Klientų aptarnavimas', accounting: 'Buhalterija',
};

const R = 'GET';
const RW = 'GET POST PUT PATCH';
const ALL = 'GET POST PUT PATCH DELETE';

// [methods, path]; a path covers itself and everything under it
const GRANTS = {
  owner: [[ALL, '/api']],
  manager: [[ALL, '/api']],
  production: [
    [RW, '/api/production'], [R, '/api/files'], ['POST', '/api/files/upload'], [ALL, '/api/todos'],
  ],
  support: [
    [ALL, '/api/inbox'], [ALL, '/api/todos'], [RW, '/api/clients'], [R, '/api/customers'], [RW, '/api/deals'], [RW, '/api/quotes'],
    [RW, '/api/files'], [R, '/api/orders'], ['POST', '/api/orders/sync'], ['PATCH', '/api/orders'], [RW, '/api/production'],
    ['GET POST PATCH', '/api/invoices'], [R, '/api/products'], [R, '/api/catalog'], [R, '/api/stores'], ['POST', '/api/stores/check'],
  ],
  accounting: [
    [ALL, '/api/accounting'], [RW, '/api/bookkeeping'], [ALL, '/api/invoices'], [ALL, '/api/todos'], [R, '/api/dashboard'], ['PUT', '/api/dashboard/prefs'],
    [R, '/api/orders'], [R, '/api/clients'], [R, '/api/customers'], [R, '/api/catalog'], [R, '/api/products'], [RW, '/api/files'], [R, '/api/stores'],
  ],
};
// kept from everyone below these, whatever the grants above say
const OWNER_ONLY = ['/api/users', '/api/admin'];
const MANAGERS_ONLY = ['/api/clients/merge', '/api/quotes/settings'];
// company bookkeeping is wider than Mossbloom: the owner and accounting only
const BOOKKEEPING = '/api/bookkeeping';

/** Pages each role sees; the first is where it starts. */
const VIEWS = {
  production: ['production', 'todos'],
  support: ['mail', 'orders', 'production', 'deals', 'clients', 'todos', 'calculator', 'invoices', 'stores'],
  accounting: ['home', 'accounting', 'bookkeeping', 'orders', 'invoices', 'clients', 'products', 'todos', 'stores'],
};

const under = (path, base) => path === base || path.startsWith(`${base}/`);

function allowed(role, method, url) {
  // Express matches paths without regard to case or a trailing slash
  const path = url.toLowerCase().replace(/\/+$/, '');
  if (under(path, '/api/auth')) return true;
  if (!ROLES[role]) return false;
  if (role !== 'owner' && OWNER_ONLY.some(p => under(path, p))) return false;
  if (!['owner', 'manager'].includes(role) && method !== 'GET' && MANAGERS_ONLY.some(p => under(path, p))) return false;
  if (under(path, BOOKKEEPING) && !['owner', 'accounting'].includes(role)) return false;
  const verb = method === 'HEAD' ? 'GET' : method;
  return GRANTS[role].some(([methods, base]) => methods.split(' ').includes(verb) && under(path, base));
}

/** null means every page. */
const views = role => VIEWS[role] || null;

module.exports = { ROLES, allowed, views };
