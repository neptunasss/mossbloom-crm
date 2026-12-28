'use strict';

// Staff accounts (owner only).
(() => {
  const $ = id => document.getElementById(id);
  let data = null;

  const option = (v, label, current) => `<option value="${v}"${v === current ? ' selected' : ''}>${esc(label)}</option>`;

  function render() {
    const roles = Object.entries(data.roles);
    $('us-form').role.innerHTML = '<option value="">Rolė…</option>' + roles.map(([v, l]) => option(v, l)).join('');
    $('us-content').innerHTML = `<table class="gm-table">
      <thead><tr><th>Darbuotojas</th><th>Rolė</th><th>Būsena</th><th></th></tr></thead>
      <tbody>${data.users.map(u => `<tr>
        <td data-label="Darbuotojas"><div><strong>${esc(u.name || u.username)}</strong><div class="gm-card-sub">${esc(u.username)}${u.id === data.me ? ' · tai jūs' : ''}</div></div></td>
        <td data-label="Rolė"><div><select class="gm-control" data-role="${u.id}" aria-label="Rolė: ${esc(u.username)}"${u.id === data.me ? ' disabled' : ''}>${roles.map(([v, l]) => option(v, l, u.role)).join('')}</select></div></td>
        <td data-label="Būsena"><div><span class="gm-chip ${u.active ? 'good' : ''}">${u.active ? 'Aktyvi' : 'Išjungta'}</span></div></td>
        <td><div>${u.id === data.me ? '' : `<button type="button" class="gm-btn" data-password="${u.id}">Naujas slaptažodis</button>
          <button type="button" class="gm-btn" data-toggle="${u.id}">${u.active ? 'Išjungti' : 'Įjungti'}</button>`}</div></td>
      </tr>`).join('')}</tbody></table>`;
  }

  async function send(url, method, body, done) {
    try {
      data.users = (await api(url, { method, body: JSON.stringify(body) })).users;
      toast(done);
    } catch (err) { toast(err.message, 'error'); }
    render();
  }

  async function load() {
    try {
      data = await api('/api/users');
      render();
    } catch (err) {
      $('us-content').innerHTML = `<p class="gm-empty gm-empty-page">${esc(err.message)}</p>`;
    }
  }

  window.initUsers = () => {
    $('us-form').onsubmit = async e => {
      e.preventDefault();
      const form = e.target;
      const before = data.users.length;
      await send('/api/users', 'POST', Object.fromEntries(new FormData(form)), 'Darbuotojas pridėtas');
      if (data.users.length > before) form.reset();
    };
    $('us-content').onchange = e => {
      const id = e.target.dataset.role;
      if (id) send(`/api/users/${id}`, 'PATCH', { role: e.target.value }, 'Rolė pakeista');
    };
    $('us-content').onclick = e => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.password) {
        const password = prompt('Naujas laikinas slaptažodis (bent 10 simbolių). Darbuotojas turės prisijungti iš naujo.');
        if (password) send(`/api/users/${b.dataset.password}`, 'PATCH', { password }, 'Slaptažodis pakeistas');
      } else if (b.dataset.toggle) {
        const user = data.users.find(u => u.id === Number(b.dataset.toggle));
        send(`/api/users/${user.id}`, 'PATCH', { active: !user.active }, user.active ? 'Paskyra išjungta' : 'Paskyra įjungta');
      }
    };
    load();
  };
})();
