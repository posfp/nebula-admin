// ====================================================================
// NEBULA POS - REAL-TIME WEB ADMIN CONTROLLER (PWA)
// Conexión directa en tiempo real con el servidor integrado del POS
// ====================================================================

const STORAGE_KEY = 'nebula_remote_config';

let config = {
  serverUrl: '', // Vacío = mismo origen (Wi-Fi local o Túnel Cloudflare)
  token: ''
};

let currentTab = 'sales';
let currentFilter = 'today';
let filterStartDate = null;
let filterEndDate = null;
let physicalInventoryItems = [];
let allProducts = [];
let editingProductSizes = [];
let autoRefreshTimer = null;

function isSameOriginHost() {
  const host = window.location.hostname || '';
  return host !== '' && !host.endsWith('github.io');
}

function getEffectiveBaseUrl(overrideServerUrl) {
  const raw = overrideServerUrl !== undefined ? overrideServerUrl : config.serverUrl;
  const trimmed = (raw || '').trim().replace(/\/+$/, '');
  if (trimmed) return trimmed;
  if (isSameOriginHost()) return window.location.origin;
  return '';
}

const escapeHtml = (str) => {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
};

const formatCurrency = (val) => {
  return new Intl.NumberFormat('es-CO', {
    style: 'currency',
    currency: 'COP',
    maximumFractionDigits: 0
  }).format(val || 0);
};

const formatDate = (isoString) => {
  if (!isoString) return '-';
  const d = new Date(isoString);
  if (isNaN(d.getTime())) return isoString;
  return d.toLocaleString('es-CO', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
};

async function apiRequest(endpoint, options = {}) {
  const baseUrl = getEffectiveBaseUrl();
  if (!baseUrl) {
    openAuthModal('Ingresa la URL de tu POS (Túnel Cloudflare o Wi-Fi).');
    throw new Error('Falta URL del servidor POS');
  }

  const url = `${baseUrl}/api/${endpoint.replace(/^\/+/, '')}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(config.token ? { 'X-Nebula-Token': config.token } : {}),
    ...(options.headers || {})
  };

  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    openAuthModal('Tu clave web es inválida o expiró. Vuelve a ingresarla.');
    throw new Error('Acceso no autorizado');
  }

  if (!res.ok) {
    let errMsg = res.statusText;
    try {
      const errBody = await res.json();
      if (errBody && errBody.error) errMsg = errBody.error;
    } catch {
      errMsg = await res.text();
    }
    throw new Error(`HTTP ${res.status}: ${errMsg}`);
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    return await res.json();
  }
  return null;
}

document.addEventListener('DOMContentLoaded', () => {
  loadConfig();
  initServiceWorker();
  initEvents();
  initDateFilters();
  switchTab('sales');

  const baseUrl = getEffectiveBaseUrl();
  if (!baseUrl || !config.token) {
    openAuthModal();
  } else {
    refreshAllData();
  }

  autoRefreshTimer = setInterval(() => {
    if (getEffectiveBaseUrl() && config.token && !document.getElementById('authModal').classList.contains('open')) {
      refreshAllData(true);
    }
  }, 10000);
});

function loadConfig() {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved) {
    try {
      config = { ...config, ...JSON.parse(saved) };
    } catch {
      config = { serverUrl: '', token: '' };
    }
  }

  const params = new URLSearchParams(window.location.search);
  const urlServer = params.get('server');
  const urlToken = params.get('token');
  let changed = false;

  if (urlServer !== null) {
    config.serverUrl = urlServer.trim().replace(/\/+$/, '');
    changed = true;
  }
  if (urlToken !== null && urlToken.trim() !== '') {
    config.token = urlToken.trim();
    changed = true;
  }

  if (changed) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    try {
      window.history.replaceState({}, document.title, window.location.pathname);
    } catch { }
  }

  syncConfigInputs();
}

function syncConfigInputs() {
  const cfgServer = document.getElementById('cfgServerUrl');
  const cfgToken = document.getElementById('cfgToken');
  const authServer = document.getElementById('authServerUrl');
  const authGroup = document.getElementById('authServerGroup');

  if (cfgServer) cfgServer.value = config.serverUrl || '';
  if (cfgToken) cfgToken.value = config.token || '';
  if (authServer) authServer.value = config.serverUrl || '';

  if (authGroup) {
    authGroup.style.display = isSameOriginHost() && !config.serverUrl ? 'none' : 'block';
  }
}

function saveConfig(newConfig) {
  config = { ...config, ...newConfig };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  syncConfigInputs();
  closeModal('settingsModal');
  closeModal('authModal');
  refreshAllData();
}

function openAuthModal(errorMessage) {
  syncConfigInputs();
  const errEl = document.getElementById('authError');
  if (errEl) {
    if (errorMessage) {
      errEl.innerText = errorMessage;
      errEl.style.display = 'block';
    } else {
      errEl.style.display = 'none';
    }
  }
  document.getElementById('authModal').classList.add('open');
}

function initServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => {
      console.log('SW registration error:', err);
    });
  }
}

function initEvents() {
  document.querySelectorAll('.nav-tab, .mobile-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab;
      if (tab) switchTab(tab);
    });
  });

  document.querySelectorAll('.pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      currentFilter = btn.dataset.filter;
      applyFilterDates();
      loadSales();
    });
  });

  document.getElementById('btnApplyDates')?.addEventListener('click', () => {
    document.querySelectorAll('.pill-btn').forEach((b) => b.classList.remove('active'));
    currentFilter = 'custom';
    filterStartDate = document.getElementById('dateStart').value;
    filterEndDate = document.getElementById('dateEnd').value;
    loadSales();
  });

  document.getElementById('btnRefresh')?.addEventListener('click', () => {
    refreshAllData();
  });

  document.getElementById('btnSettings')?.addEventListener('click', () => {
    syncConfigInputs();
    document.getElementById('settingsModal').classList.add('open');
  });

  document.getElementById('btnLogout')?.addEventListener('click', () => {
    config.token = '';
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    closeModal('settingsModal');
    openAuthModal();
  });

  document.getElementById('settingsForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const serverUrl = document.getElementById('cfgServerUrl').value.trim().replace(/\/+$/, '');
    const pin = document.getElementById('cfgToken').value.trim();
    await authenticateAndConnect(serverUrl, pin, null);
  });

  document.getElementById('authForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const serverUrl = document.getElementById('authServerUrl').value.trim().replace(/\/+$/, '');
    const pin = document.getElementById('authPin').value.trim();
    const errEl = document.getElementById('authError');
    await authenticateAndConnect(serverUrl, pin, errEl);
  });

  document.getElementById('btnOpenAddStock')?.addEventListener('click', () => {
    document.getElementById('addStockForm').reset();
    document.getElementById('addStockModal').classList.add('open');
  });

  document.getElementById('addStockForm')?.addEventListener('submit', handleAddStockSubmit);
  document.getElementById('editProductForm')?.addEventListener('submit', handleEditProductSubmit);

  document.getElementById('productSearch')?.addEventListener('input', (e) => {
    const q = e.target.value.toLowerCase().trim();
    renderProducts(allProducts.filter(p =>
      p.name.toLowerCase().includes(q) ||
      (p.category_name && p.category_name.toLowerCase().includes(q))
    ));
  });
}

async function authenticateAndConnect(serverUrl, pinOrPassword, errorEl) {
  const baseUrl = getEffectiveBaseUrl(serverUrl);
  if (!baseUrl) {
    if (errorEl) {
      errorEl.innerText = 'Debes ingresar la URL de tu POS.';
      errorEl.style.display = 'block';
    }
    return;
  }

  try {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pinOrPassword, username: 'admin', password: pinOrPassword })
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Clave incorrecta');
    }

    saveConfig({
      serverUrl: serverUrl,
      token: data.token || pinOrPassword
    });
  } catch (err) {
    const msg = err.message || 'No se pudo conectar al POS';
    if (errorEl) {
      errorEl.innerText = msg;
      errorEl.style.display = 'block';
    } else {
      alert(msg);
    }
  }
}

function switchTab(tabName) {
  currentTab = tabName;
  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === tabName);
  });
  document.querySelectorAll('.mobile-nav-btn').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.tab === tabName);
  });
  document.querySelectorAll('.view-section').forEach((sec) => {
    sec.classList.toggle('active', sec.id === `view-${tabName}`);
  });
}

const formatYMD = (d) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

function initDateFilters() {
  const today = formatYMD(new Date());
  document.getElementById('dateStart').value = today;
  document.getElementById('dateEnd').value = today;
  applyFilterDates();
}

function applyFilterDates() {
  const now = new Date();
  if (currentFilter === 'today') {
    filterStartDate = formatYMD(now);
    filterEndDate = formatYMD(now);
  } else if (currentFilter === 'yesterday') {
    const yest = new Date(now);
    yest.setDate(yest.getDate() - 1);
    filterStartDate = formatYMD(yest);
    filterEndDate = formatYMD(yest);
  } else if (currentFilter === 'week') {
    const start = new Date(now);
    const day = start.getDay() || 7;
    start.setDate(start.getDate() - day + 1);
    filterStartDate = formatYMD(start);
    filterEndDate = formatYMD(now);
  } else if (currentFilter === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    filterStartDate = formatYMD(start);
    filterEndDate = formatYMD(now);
  } else if (currentFilter === 'all') {
    filterStartDate = null;
    filterEndDate = null;
  }
}

async function refreshAllData() {
  const statusBadge = document.getElementById('statusBadge');
  const statusText = document.getElementById('statusText');

  try {
    await loadHealth();
    await Promise.all([
      loadSales(),
      loadInventory(),
      loadInventoryLogs(),
      loadProducts(),
      loadShifts()
    ]);

    statusBadge.style.background = 'rgba(16, 185, 129, 0.15)';
    statusBadge.style.color = '#10B981';
    statusText.innerText = 'En Vivo (POS)';
  } catch (err) {
    console.error('Data refresh error:', err);
    statusBadge.style.background = 'rgba(239, 68, 68, 0.15)';
    statusBadge.style.color = '#EF4444';
    statusText.innerText = 'Sin Conexión';
  }
}

async function loadHealth() {
  const baseUrl = getEffectiveBaseUrl();
  if (!baseUrl) return;
  const res = await fetch(`${baseUrl}/api/health`);
  if (!res.ok) throw new Error('POS no responde');
  const health = await res.json();
  const badge = document.getElementById('storeNameBadge');
  if (badge && health.businessName) {
    badge.innerText = health.businessName;
  }
}

async function loadSales() {
  const qs = new URLSearchParams();
  if (filterStartDate) qs.set('start', filterStartDate);
  if (filterEndDate) qs.set('end', filterEndDate);
  const query = qs.toString();
  const endpoint = query ? `sales?${query}` : 'sales';

  try {
    const sales = await apiRequest(endpoint);
    renderSales(sales || []);
  } catch (e) {
    document.getElementById('salesTableBody').innerHTML = `
      <tr>
        <td colspan="7">
          <div class="empty-state">
            <p style="color: var(--warning);">No se pudieron cargar las ventas: ${escapeHtml(e.message)}</p>
          </div>
        </td>
      </tr>`;
  }
}

function renderSales(sales) {
  let totalSales = 0;
  let cashSales = 0;
  let cardSales = 0;

  sales.forEach((s) => {
    const val = Number(s.total) || 0;
    totalSales += val;
    const method = (s.payment_method || '').toLowerCase();
    if (method.includes('mixto') || method.includes('combinado')) {
      const cashPart = s.cash_amount != null ? Number(s.cash_amount) : val;
      const transPart = s.transfer_amount != null ? Number(s.transfer_amount) : Math.max(0, val - cashPart);
      cashSales += cashPart;
      cardSales += transPart;
    } else if (method.includes('efectivo') || method.includes('cash')) {
      cashSales += val;
    } else {
      cardSales += val;
    }
  });

  const avgTicket = sales.length > 0 ? totalSales / sales.length : 0;

  document.getElementById('kpiTotalSales').innerText = formatCurrency(totalSales);
  document.getElementById('kpiSalesSubtitle').innerText = `${sales.length} transacciones registradas`;
  document.getElementById('kpiAvgTicket').innerText = formatCurrency(avgTicket);
  document.getElementById('kpiCashSales').innerText = formatCurrency(cashSales);
  document.getElementById('kpiCardSales').innerText = formatCurrency(cardSales);
  document.getElementById('salesCountBadge').innerText = `${sales.length} Ventas`;

  const tbody = document.getElementById('salesTableBody');
  if (sales.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7">
          <div class="empty-state">
            <div class="empty-icon">🧾</div>
            <p>No se encontraron transacciones en este período.</p>
          </div>
        </td>
      </tr>`;
    return;
  }

  window._latestSalesById = new Map(sales.map(s => [String(s.id), s]));

  tbody.innerHTML = sales.map((s) => {
    const method = s.payment_method || 'Efectivo';
    let badgeClass = 'badge-cash';
    if (method.toLowerCase().includes('tarjeta')) badgeClass = 'badge-card';
    if (method.toLowerCase().includes('transferencia') || method.toLowerCase().includes('mixto')) badgeClass = 'badge-transfer';

    return `
      <tr>
        <td><strong>#${escapeHtml(s.turn_number || s.id)}</strong></td>
        <td>${escapeHtml(formatDate(s.created_at))}</td>
        <td>${escapeHtml(s.table_name || 'Mostrador')}</td>
        <td>${escapeHtml(s.user_name || 'Caja')}</td>
        <td><span class="badge ${badgeClass}">${escapeHtml(method)}</span></td>
        <td style="font-weight: 700; color: #FFF;">${formatCurrency(s.total)}</td>
        <td style="text-align: right;">
          <button class="btn-secondary" style="padding: 5px 10px; font-size: 0.78rem;" onclick="viewTicketDetail('${s.id}')">
            Ver Ticket
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

window.viewTicketDetail = function (saleId) {
  const sale = window._latestSalesById?.get(String(saleId));
  if (!sale) return;

  document.getElementById('modalTicketTitle').innerText = `Ticket Turno #${sale.turn_number || sale.id}`;
  document.getElementById('modalTicketMeta').innerText = `${formatDate(sale.created_at)} | Mesa: ${sale.table_name || 'Sin Mesa'} | Cajero: ${sale.user_name || 'Caja'}`;

  const items = Array.isArray(sale.items) ? sale.items : [];
  const itemsContainer = document.getElementById('modalTicketItems');

  if (items.length === 0) {
    itemsContainer.innerHTML = `<p style="color: var(--text-muted); padding: 12px 0;">No se detallaron ítems en el registro.</p>`;
  } else {
    itemsContainer.innerHTML = items.map(item => `
      <div class="ticket-item">
        <div>
          <strong style="color: #FFF;">${item.quantity || 1}x ${escapeHtml(item.product_name || 'Producto')}</strong>
          <div style="font-size: 0.75rem; color: var(--text-muted);">${formatCurrency(item.unit_price || 0)} c/u</div>
        </div>
        <div style="font-weight: 700; color: #FFF;">
          ${formatCurrency(item.subtotal || ((item.quantity || 1) * (item.unit_price || 0)))}
        </div>
      </div>
    `).join('');
  }

  document.getElementById('modalSubtotal').innerText = formatCurrency(sale.subtotal || sale.total);
  document.getElementById('modalDiscount').innerText = formatCurrency(sale.discount || 0);
  document.getElementById('modalGrandTotal').innerText = formatCurrency(sale.total || 0);

  document.getElementById('ticketModal').classList.add('open');
};

async function loadInventory() {
  try {
    const items = await apiRequest('inventory');
    physicalInventoryItems = items || [];
    renderInventory(physicalInventoryItems);
  } catch (e) {
    document.getElementById('inventoryTableBody').innerHTML = `
      <tr>
        <td colspan="6">
          <div class="empty-state">
            <p style="color: var(--warning);">No se pudo cargar el inventario físico: ${escapeHtml(e.message)}</p>
          </div>
        </td>
      </tr>`;
  }
}

function renderInventory(items) {
  const tbody = document.getElementById('inventoryTableBody');
  const select = document.getElementById('stockItemSelect');

  select.innerHTML = items.map(item =>
    `<option value="${item.id}">${escapeHtml(item.name)} (${escapeHtml(item.unit_name || 'unidades')})</option>`
  ).join('');

  if (items.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6">
          <div class="empty-state">
            <div class="empty-icon">📦</div>
            <p>No hay elementos de inventario físico registrados.</p>
          </div>
        </td>
      </tr>`;
    return;
  }

  window._inventoryById = new Map(items.map(i => [String(i.id), i]));

  tbody.innerHTML = items.map(item => {
    const isLow = Number(item.current_stock) <= Number(item.min_stock);
    return `
      <tr>
        <td><strong style="color: #FFF;">${escapeHtml(item.name)}</strong></td>
        <td style="font-size: 1.05rem; font-weight: 800; color: ${isLow ? '#F87171' : '#34D399'};">
          ${item.current_stock}
        </td>
        <td style="color: var(--text-muted);">${item.min_stock}</td>
        <td>${escapeHtml(item.unit_name || 'unidades')}</td>
        <td>
          <span class="badge ${isLow ? 'badge-danger' : 'badge-success'}">
            ${isLow ? '⚠️ Stock Bajo' : '✓ Stock Óptimo'}
          </span>
        </td>
        <td style="text-align: right; white-space: nowrap;">
          <button class="btn-secondary" style="padding: 5px 10px; font-size: 0.78rem; margin-right: 4px;" onclick="openQuickStockModal('${item.id}')">
            ➕ Añadir
          </button>
          <button class="btn-secondary" style="padding: 5px 10px; font-size: 0.78rem; color: #EF4444;" onclick="deletePhysicalItem('${item.id}')">
            🗑 Eliminar
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

window.deletePhysicalItem = async function(itemId) {
  const item = window._inventoryById?.get(String(itemId));
  const name = item?.name || 'este elemento';
  if (!confirm(`¿Estás seguro de eliminar '${name}' del POS?`)) return;
  try {
    await apiRequest('inventory/delete', {
      method: 'POST',
      body: JSON.stringify({ id: Number(itemId) })
    });
    await loadInventory();
    await loadInventoryLogs();
  } catch (err) {
    alert(`Error al eliminar: ${err.message}`);
  }
};

window.openQuickStockModal = function(itemId) {
  document.getElementById('addStockForm').reset();
  document.getElementById('stockItemSelect').value = String(itemId);
  document.getElementById('addStockModal').classList.add('open');
};

async function handleAddStockSubmit(e) {
  e.preventDefault();
  const btn = document.getElementById('btnSaveStock');
  btn.disabled = true;
  btn.innerText = 'Guardando...';

  try {
    const itemId = Number(document.getElementById('stockItemSelect').value);
    const qty = Number(document.getElementById('stockQuantity').value);
    const concept = document.getElementById('stockConcept').value.trim();

    await apiRequest('inventory/add-stock', {
      method: 'POST',
      body: JSON.stringify({ itemId, quantity: qty, concept })
    });

    closeModal('addStockModal');
    await loadInventory();
    await loadInventoryLogs();
  } catch (err) {
    alert(`Error al registrar stock: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.innerText = 'Guardar Ingreso';
  }
}

async function loadInventoryLogs() {
  try {
    const logs = await apiRequest('inventory/logs?limit=30');
    const tbody = document.getElementById('inventoryLogsBody');

    if (!logs || logs.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6">
            <div class="empty-state">
              <p>No hay registros de movimientos recientes.</p>
            </div>
          </td>
        </tr>`;
      return;
    }

    tbody.innerHTML = logs.map(l => {
      const isPositive = Number(l.quantity) > 0;
      return `
        <tr>
          <td>${escapeHtml(formatDate(l.created_at))}</td>
          <td><strong style="color: #FFF;">${escapeHtml(l.item_name)}</strong></td>
          <td style="color: var(--text-muted);">${escapeHtml(l.concept || 'Movimiento')}</td>
          <td style="font-weight: 700; color: ${isPositive ? '#34D399' : '#F87171'};">
            ${isPositive ? `+${l.quantity}` : l.quantity}
          </td>
          <td>${l.previous_stock}</td>
          <td><strong style="color: #FFF;">${l.new_stock}</strong></td>
        </tr>
      `;
    }).join('');
  } catch { }
}

async function loadProducts() {
  try {
    const products = await apiRequest('products');
    allProducts = products || [];
    const q = (document.getElementById('productSearch')?.value || '').toLowerCase().trim();
    const filtered = q
      ? allProducts.filter(p => p.name.toLowerCase().includes(q) || (p.category_name && p.category_name.toLowerCase().includes(q)))
      : allProducts;
    renderProducts(filtered);
  } catch (e) {
    document.getElementById('productsTableBody').innerHTML = `
      <tr>
        <td colspan="6">
          <div class="empty-state">
            <p style="color: var(--warning);">No se pudieron cargar los productos: ${escapeHtml(e.message)}</p>
          </div>
        </td>
      </tr>`;
  }
}

function renderProducts(products) {
  const tbody = document.getElementById('productsTableBody');
  if (products.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6">
          <div class="empty-state">
            <div class="empty-icon">🍸</div>
            <p>No se encontraron productos en el catálogo.</p>
          </div>
        </td>
      </tr>`;
    return;
  }

  window._productsById = new Map(products.map(p => [String(p.id), p]));

  tbody.innerHTML = products.map(p => {
    const sizesHtml = Array.isArray(p.sizes) && p.sizes.length > 0
      ? `<div style="font-size: 0.76rem; color: var(--text-muted); margin-top: 2px;">${p.sizes.map(s => `${escapeHtml(s.name)}: ${formatCurrency(s.price)}`).join(' | ')}</div>`
      : '';

    return `
      <tr>
        <td><strong style="color: #FFF;">${escapeHtml(p.name)}</strong></td>
        <td><span class="badge badge-card">${escapeHtml(p.category_name || 'General')}</span></td>
        <td>
          <div style="font-size: 1.05rem; font-weight: 800; color: #FFF;">${formatCurrency(p.price)}</div>
          ${sizesHtml}
        </td>
        <td>
          ${p.is_physical_inventory_tracked
            ? `<span class="badge badge-success">📦 Descuenta Físico</span>`
            : `<span style="color: var(--text-muted); font-size: 0.8rem;">Estándar</span>`}
        </td>
        <td>
          <span class="badge ${p.is_active ? 'badge-success' : 'badge-danger'}">
            ${p.is_active ? 'Activo' : 'Inactivo'}
          </span>
        </td>
        <td style="text-align: right;">
          <button class="btn-secondary" style="padding: 5px 10px; font-size: 0.78rem;" onclick="openEditProductModal('${p.id}')">
            ✏️ Modificar
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

window.openEditProductModal = function(prodId) {
  const prod = window._productsById?.get(String(prodId));
  if (!prod) return;

  document.getElementById('editProductId').value = prod.id;
  document.getElementById('editProductName').value = prod.name;
  document.getElementById('editProductPrice').value = prod.price || 0;
  document.getElementById('editProductActive').value = prod.is_active ? 'true' : 'false';

  const container = document.getElementById('editProductSizesContainer');
  editingProductSizes = Array.isArray(prod.sizes) ? prod.sizes : [];

  if (editingProductSizes.length > 0) {
    container.innerHTML = editingProductSizes.map(sz => `
      <div class="form-group">
        <label class="form-label">Presentación: ${escapeHtml(sz.name)} ($ COP)</label>
        <input type="number" class="form-control size-price-input" data-size-id="${sz.id}" value="${sz.price || 0}" min="0" step="100" required>
      </div>
    `).join('');
  } else {
    container.innerHTML = '';
  }

  document.getElementById('editProductModal').classList.add('open');
};

async function handleEditProductSubmit(e) {
  e.preventDefault();
  const btn = document.getElementById('btnSaveProduct');
  btn.disabled = true;
  btn.innerText = 'Actualizando...';

  try {
    const prodId = Number(document.getElementById('editProductId').value);
    const price = Number(document.getElementById('editProductPrice').value);
    const isActive = document.getElementById('editProductActive').value === 'true';

    const sizeInputs = document.querySelectorAll('.size-price-input');
    const sizes = Array.from(sizeInputs).map(inp => ({
      id: Number(inp.dataset.sizeId),
      price: Number(inp.value)
    }));

    await apiRequest('products/update', {
      method: 'POST',
      body: JSON.stringify({ id: prodId, price, is_active: isActive, sizes })
    });

    closeModal('editProductModal');
    await loadProducts();
  } catch (err) {
    alert(`Error al actualizar producto: ${err.message}`);
  } finally {
    btn.disabled = false;
    btn.innerText = 'Actualizar Precio';
  }
}

async function loadShifts() {
  try {
    const shifts = await apiRequest('shifts?limit=30');
    const tbody = document.getElementById('shiftsTableBody');

    if (!shifts || shifts.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7">
            <div class="empty-state">
              <div class="empty-icon">⏰</div>
              <p>No hay reportes de turno registrados.</p>
            </div>
          </td>
        </tr>`;
      return;
    }

    tbody.innerHTML = shifts.map(s => {
      const discounts = Array.isArray(s.physical_discounts) ? s.physical_discounts : [];
      const discountsText = discounts.length > 0
        ? discounts.map(d => `${escapeHtml(d.item_name)}: ${d.quantity}`).join(', ')
        : '-';
      const isOpen = (s.status || '').toUpperCase() === 'OPEN';

      return `
        <tr>
          <td>
            <strong>#${s.shift_id || s.id}</strong>
            ${isOpen ? '<span class="badge badge-success" style="margin-left: 6px;">Abierto</span>' : ''}
          </td>
          <td>${escapeHtml(s.user_name || 'Cajero')}</td>
          <td>${escapeHtml(formatDate(s.started_at))}</td>
          <td>${s.ended_at ? escapeHtml(formatDate(s.ended_at)) : '<span style="color: #34D399;">En curso</span>'}</td>
          <td style="font-weight: 700; color: #34D399;">${formatCurrency(s.total_sales)}</td>
          <td style="color: #F87171;">${formatCurrency(s.total_expenses)}</td>
          <td style="font-size: 0.8rem; color: #A78BFA;">${discountsText}</td>
        </tr>
      `;
    }).join('');
  } catch { }
}

window.closeModal = function(modalId) {
  document.getElementById(modalId)?.classList.remove('open');
};

window.addEventListener('click', (e) => {
  if (e.target.classList.contains('modal-backdrop') && e.target.id !== 'authModal') {
    e.target.classList.remove('open');
  }
});
