'use strict';

let todosData = [];
let todosStats = {};
let todoFilter = { status: 'all', priority: 'all' };
let todoQuickPriority = 'medium';
let _editTodoId = null;

// ── Init ──────────────────────────────────────────────────────────────────────

const todayLocal = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toLocaleDateString('sv-SE');

function todoStoreOptions(emptyLabel) {
  return `<option value="">${emptyLabel}</option>` +
    window.STORE_LIST.map(s => `<option value="${s.id}">${s.name}</option>`).join('') + '<option value="b2b">B2B</option>';
}

function initTodos() {
  const filter = document.getElementById('todo-store-filter');
  if (!filter.options.length) filter.innerHTML = todoStoreOptions('Visos parduotuvės');
  setupTodoQuickAdd();
  loadTodos();
}

function setupTodoQuickAdd() {
  const input = document.getElementById('todo-quick-input');
  if (!input || input._todoSetup) return;
  input._todoSetup = true;

  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') todoQuickAdd();
  });

  document.getElementById('todo-priority-dots').addEventListener('click', e => {
    const dot = e.target.closest('[data-priority]');
    if (!dot) return;
    todoQuickPriority = dot.dataset.priority;
    document.querySelectorAll('#todo-priority-dots [data-priority]').forEach(d => d.classList.remove('active'));
    dot.classList.add('active');
  });

  // 'n' shortcut to focus quick-add
  document.addEventListener('keydown', e => {
    if (e.key === 'n' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') {
      const v = document.getElementById('view-todos');
      if (v && !v.hidden) {
        e.preventDefault();
        input.focus();
      }
    }
  });
}

// ── Load ──────────────────────────────────────────────────────────────────────

async function loadTodos() {
  try {
    const p = new URLSearchParams();
    if (todoFilter.status !== 'all') p.set('status', todoFilter.status);
    if (todoFilter.priority !== 'all') p.set('priority', todoFilter.priority);
    const sort = document.getElementById('todo-sort')?.value || 'created';
    p.set('sort', sort);
    const store = document.getElementById('todo-store-filter')?.value;
    if (store) p.set('store_id', store);

    const who = document.getElementById('todo-assignee-filter');
    if (who.value) p.set('assignee', who.value);

    const { todos, stats, assignees } = await api(`/api/todos?${p}`);
    const chosen = who.value;
    who.innerHTML = '<option value="">Visi atsakingi</option>' + (assignees || []).map(a => `<option value="${esc(a)}"${a === chosen ? ' selected' : ''}>${esc(a)}</option>`).join('');
    document.getElementById('todo-assignees').innerHTML = (assignees || []).map(a => `<option value="${esc(a)}">`).join('');
    todosData = todos || [];
    todosStats = stats || {};
    renderTodoStats();
    renderTodoList();
  } catch (err) {
    toast('Klaida kraunant užduotis: ' + err.message, 'error');
  }
}

// ── Stats ──────────────────────────────────────────────────────────────────────

function renderTodoStats() {
  const s = todosStats;
  document.getElementById('todo-stat-active').textContent = s.active ?? 0;
  document.getElementById('todo-stat-overdue').textContent = s.overdue ?? 0;
  document.getElementById('todo-stat-week').textContent = s.completed_week ?? 0;
  document.getElementById('todo-stat-high').textContent = s.high_priority ?? 0;
}

// ── Render List ───────────────────────────────────────────────────────────────

function renderTodoList() {
  const container = document.getElementById('todos-list');
  const emptyEl = document.getElementById('todos-empty');

  const active = todosData.filter(t => t.status !== 'completed');
  const completed = todosData.filter(t => t.status === 'completed');

  if (!todosData.length) {
    container.innerHTML = '';
    emptyEl.hidden = false;
    return;
  }
  emptyEl.hidden = true;

  const today = todayLocal();
  const weekEnd = todayLocal(7);

  // Group active tasks
  const groups = [
    { key: 'overdue',  label: 'Vėluoja',    tasks: active.filter(t => t.due_date && t.due_date < today) },
    { key: 'today',    label: 'Šiandien',   tasks: active.filter(t => t.due_date === today) },
    { key: 'week',     label: 'Šią savaitę',tasks: active.filter(t => t.due_date && t.due_date > today && t.due_date <= weekEnd) },
    { key: 'later',    label: 'Vėliau',     tasks: active.filter(t => t.due_date && t.due_date > weekEnd) },
    { key: 'nodate',   label: 'Be termino', tasks: active.filter(t => !t.due_date) },
  ];

  let html = '';
  for (const g of groups) {
    if (!g.tasks.length) continue;
    const headerClass = g.key === 'overdue' ? 'todo-group-header overdue' : 'todo-group-header';
    html += `<div class="todo-group">
      <div class="${headerClass}">${esc(g.label)}</div>
      ${g.tasks.map(t => renderTodoRow(t, today)).join('')}
    </div>`;
  }

  // Completed section (collapsed by default)
  if (completed.length) {
    html += `<details class="todo-completed-section" id="todos-completed-details">
      <summary class="todo-completed-summary">Užbaigtos (${completed.length})</summary>
      <div class="todo-group todo-group-completed">
        ${completed.map(t => renderTodoRow(t, today)).join('')}
      </div>
    </details>`;
  }

  container.innerHTML = html;
}

function renderTodoRow(t, today) {
  const isDone = t.status === 'completed';
  const dueHtml = renderDueDate(t.due_date, today, isDone);
  const priBadge = renderPriorityBadge(t.priority);
  const catTag = t.category ? `<span class="todo-category-tag">${esc(t.category)}</span>` : '';

  return `<div class="todo-row${isDone ? ' todo-row-done' : ''}" data-id="${t.id}" onclick="openTodoEdit(${t.id})">
    <button class="todo-checkbox${isDone ? ' checked' : ''}" onclick="event.stopPropagation();toggleTodo(${t.id}, ${isDone})" title="${isDone ? 'Atnaujinti' : 'Pažymėti užbaigta'}">
      ${isDone ? '<svg viewBox="0 0 12 12" fill="none" width="12" height="12"><path d="M2 6l3 3 5-5" stroke="white" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>' : ''}
    </button>
    <div class="todo-row-body">
      <span class="todo-row-title${isDone ? ' done-text' : ''}">${esc(t.title)}</span>
      <div class="todo-row-meta">
        ${priBadge}
        ${dueHtml}
        ${catTag}
        ${t.store_id ? `<span class="todo-category-tag">${esc(window.STORE_LIST.find(s => s.id === t.store_id)?.name || 'B2B')}</span>` : ''}
        ${t.order_ref ? `<span class="todo-category-tag">${esc(t.order_ref)}</span>` : ''}
        ${t.assignee ? `<span class="todo-category-tag">${esc(t.assignee)}</span>` : ''}
        ${t.repeat ? `<span class="todo-category-tag">${{ daily: 'Kasdien', weekly: 'Kas savaitę', monthly: 'Kas mėnesį' }[t.repeat]}</span>` : ''}
        ${t.deal_id ? `<button type="button" class="todo-link" onclick="event.stopPropagation();switchView('deals');openDealModal(${Number(t.deal_id)})">B2B-D${Number(t.deal_id)}</button>` : ''}
        ${t.thread_id ? `<a class="todo-link" href="/?mail=${Number(t.thread_id)}" onclick="event.stopPropagation()">Laiškas</a>` : ''}
        ${t.customer_email ? `<button type="button" class="todo-link" data-email="${esc(t.customer_email)}" onclick="event.stopPropagation();openCustomerPanel(this.dataset.email)">Klientas</button>` : ''}
      </div>
    </div>
    <div class="todo-row-actions">
      <button class="todo-action-btn" onclick="event.stopPropagation();openTodoEdit(${t.id})" title="Redaguoti">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="13" height="13"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
      </button>
      <button class="todo-action-btn todo-action-delete" onclick="event.stopPropagation();deleteTodo(${t.id})" title="Ištrinti">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="13" height="13"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>
      </button>
    </div>
  </div>`;
}

function renderDueDate(due_date, today, isDone) {
  if (!due_date || isDone) return '';
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const diff = Math.round((new Date(due_date) - new Date(today)) / 86400000);
  let cls = 'todo-due';
  let label = new Date(due_date).toLocaleDateString('lt-LT', { month: 'short', day: 'numeric' });

  if (diff < 0) {
    cls = 'todo-due overdue';
    label += ` · Vėluoja ${-diff}d`;
  } else if (diff === 0) {
    cls = 'todo-due today';
    label = 'Šiandien';
  } else if (diff === 1) {
    cls = 'todo-due soon';
    label = 'Rytoj';
  }

  return `<span class="${cls}">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="11" height="11"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
    ${esc(label)}
  </span>`;
}

function renderPriorityBadge(priority) {
  const map = {
    high:   { cls: 'todo-pri-badge high',   label: 'Aukštas' },
    medium: { cls: 'todo-pri-badge medium', label: 'Vidutinis' },
    low:    { cls: 'todo-pri-badge low',    label: 'Žemas' },
  };
  const m = map[priority] || map.medium;
  return `<span class="${m.cls}">${m.label}</span>`;
}

// ── Quick Add ─────────────────────────────────────────────────────────────────

async function todoQuickAdd() {
  const input = document.getElementById('todo-quick-input');
  const title = input.value.trim();
  if (!title) { input.focus(); return; }

  const due_date = document.getElementById('todo-quick-due').value || null;

  try {
    await api('/api/todos', {
      method: 'POST',
      body: JSON.stringify({ title, priority: todoQuickPriority, due_date }),
    });
    input.value = '';
    document.getElementById('todo-quick-due').value = '';
    await loadTodos();
    toast('Užduotis pridėta');
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Toggle complete ────────────────────────────────────────────────────────────

async function toggleTodo(id, isDone) {
  const newStatus = isDone ? 'pending' : 'completed';
  const row = document.querySelector(`.todo-row[data-id="${id}"]`);

  try {
    await api(`/api/todos/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: newStatus }),
    });
    await loadTodos();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Edit modal ────────────────────────────────────────────────────────────────

function fillTodoModal(t) {
  document.getElementById('todo-edit-title').value = t.title || '';
  document.getElementById('todo-edit-desc').value = t.description || '';
  document.getElementById('todo-edit-priority').value = t.priority || 'medium';
  document.getElementById('todo-edit-due').value = t.due_date || '';
  document.getElementById('todo-edit-category').value = t.category || '';
  const store = document.getElementById('todo-edit-store');
  store.innerHTML = todoStoreOptions('—');
  store.value = t.store_id || '';
  document.getElementById('todo-edit-order').value = t.order_ref || '';
  document.getElementById('todo-edit-email').value = t.customer_email || '';
  document.getElementById('todo-edit-remind').checked = !!t.remind;
  document.getElementById('todo-edit-days').value = t.remind_days ?? 1;
  document.getElementById('todo-edit-assignee').value = t.assignee || '';
  document.getElementById('todo-edit-repeat').value = t.repeat || '';
  fillTodoDeals(t.deal_id);
  document.getElementById('todo-edit-link').innerHTML = t.thread_id && _editTodoId
    ? `<a href="/?mail=${Number(t.thread_id)}">Atidaryti susijusį laišką</a>` : '';
  document.getElementById('todo-edit-title-label').textContent = _editTodoId ? 'Redaguoti užduotį' : 'Nauja užduotis';
  document.getElementById('todo-edit-delete-btn').hidden = !_editTodoId;
  document.getElementById('todo-edit-modal').hidden = false;
}

async function fillTodoDeals(current) {
  const select = document.getElementById('todo-edit-deal');
  const keep = current ? `<option value="${Number(current)}" selected>B2B-D${Number(current)}</option>` : '';
  select.innerHTML = '<option value="">—</option>' + keep;
  try {
    const { deals } = await api('/api/deals');
    select.innerHTML = '<option value="">—</option>' + deals
      .filter(d => d.id === Number(current) || !['done', 'lost'].includes(d.stage))
      .map(d => `<option value="${d.id}"${d.id === Number(current) ? ' selected' : ''}>${esc(d.company || d.customer_name)} — ${esc((d.description || '').slice(0, 50))}</option>`).join('');
  } catch { /* the current link stays selected */ }
}

function openTodoEdit(id) {
  const t = todosData.find(x => x.id === id);
  if (!t) return;
  _editTodoId = id;
  fillTodoModal(t);
}

// Used by the inbox, orders and deals to create a task with its links filled in
let _todoLinks = {};
function openTaskModal(prefill = {}) {
  _editTodoId = null;
  _todoLinks = { thread_id: prefill.thread_id || null, deal_id: prefill.deal_id || null };
  fillTodoModal(prefill);
}

function closeTodoEditModal() {
  document.getElementById('todo-edit-modal').hidden = true;
  _editTodoId = null;
  _todoLinks = {};
}

async function saveTodoEdit() {
  const title = document.getElementById('todo-edit-title').value.trim();
  if (!title) { toast('Pavadinimas būtinas', 'error'); return; }

  const data = {
    title,
    description: document.getElementById('todo-edit-desc').value.trim(),
    priority: document.getElementById('todo-edit-priority').value,
    due_date: document.getElementById('todo-edit-due').value || '',
    category: document.getElementById('todo-edit-category').value.trim(),
    store_id: document.getElementById('todo-edit-store').value,
    order_ref: document.getElementById('todo-edit-order').value.trim(),
    customer_email: document.getElementById('todo-edit-email').value.trim(),
    remind: document.getElementById('todo-edit-remind').checked,
    remind_days: document.getElementById('todo-edit-days').value,
    assignee: document.getElementById('todo-edit-assignee').value.trim(),
    repeat: document.getElementById('todo-edit-repeat').value,
    deal_id: document.getElementById('todo-edit-deal').value,
  };

  try {
    if (_editTodoId) await api(`/api/todos/${_editTodoId}`, { method: 'PATCH', body: JSON.stringify(data) });
    else await api('/api/todos', { method: 'POST', body: JSON.stringify({ ..._todoLinks, ...data }) });
    toast('Užduotis išsaugota');
    closeTodoEditModal();
    if (state.currentView === 'todos') await loadTodos();
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

async function deleteTodoFromModal() {
  if (!_editTodoId) return;
  if (!confirm('Ištrinti šią užduotį?')) return;
  await deleteTodo(_editTodoId);
  closeTodoEditModal();
}

async function deleteTodo(id) {
  try {
    await api(`/api/todos/${id}`, { method: 'DELETE' });
    todosData = todosData.filter(t => t.id !== id);
    renderTodoList();
    toast('Užduotis ištrinta');
  } catch (err) {
    toast('Klaida: ' + err.message, 'error');
  }
}

// ── Filters ───────────────────────────────────────────────────────────────────

function setTodoStatusFilter(status, btn) {
  todoFilter.status = status;
  document.querySelectorAll('[data-todo-status]').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  loadTodos();
}

function setTodoPriFilter(priority, btn) {
  todoFilter.priority = priority;
  document.querySelectorAll('[data-todo-pri]').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  loadTodos();
}

// opened from the dashboard
function showTodos(status) {
  todoFilter.status = status;
  document.querySelectorAll('[data-todo-status]').forEach(b => b.classList.toggle('active', b.dataset.todoStatus === status));
}

async function openTodoRecord(id) {
  showTodos('all');
  await loadTodos();
  openTodoEdit(id);
}
