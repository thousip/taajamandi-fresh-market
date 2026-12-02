// TaajaMandi storefront — admin extras (overnight build, 20 Nov 2026): banners, offers (deals), free gifts,
// memberships, suppliers and purchase orders, support tickets and basic reports.
// Every write goes through RLS (admin/manager policies) or an audited server function; config tables are audited by
// database triggers. Campaigns are created DISABLED; enabling asks for confirmation. Plain script after extras.js.
'use strict';

ADMIN_TABS.push(['banners', 'Banners'], ['deals', 'Offers'], ['coupons', 'Coupons'], ['freeitems', 'Free gifts'], ['freeoffers', 'Free item offers'], ['memberships', 'Memberships'],
  ['suppliers', 'Suppliers'], ['support', 'Support'], ['reports', 'Reports']);
const ADMIN_EXTRA_TABS = {
  banners: adminBanners, deals: adminDeals, coupons: adminCoupons, freeitems: adminFreeItems, freeoffers: adminFreeOffers, memberships: adminMemberships,
  suppliers: adminSuppliers, support: adminSupport, reports: adminReports,
};
const istTime = (ts) => ts ? new Date(ts).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '—';
const toIso = (v) => v ? new Date(v).toISOString() : null;
const paiseOrNull = (raw) => { const s = String(raw ?? '').trim(); if (!s) return null; if (s === '0') return 0; return rupeesToPaise(s); };
async function adminVariantOptions() {
  const [{ data: vars }, { data: prods }] = await Promise.all([
    supabase.from('product_variants').select('id,product_id,name,price_paise,is_active').eq('is_active', true),
    supabase.from('products').select('id,name').eq('is_active', true).order('name'),
  ]);
  const byProduct = new Map((prods || []).map(p => [p.id, p.name]));
  return (vars || []).filter(v => byProduct.has(v.product_id))
    .map(v => ({ id: v.id, label: `${byProduct.get(v.product_id)} · ${v.name} (${fmt(rupees(v.price_paise))})`, price: v.price_paise }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
const variantSelect = (id, opts, selected = '') => `<select id="${id}" required><option value="">Choose a size</option>${opts.map(o => `<option value="${esc(o.id)}" ${o.id === selected ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
const adminError = (e) => { notify(e?.message || 'Could not save.'); };

// ------------------------------------------------------------------ banners
async function adminBanners() {
  const { data, error } = await supabase.from('promo_banners').select('*').order('sort_order');
  if (error) throw error;
  $('adminBody').innerHTML = `<h2>Banners</h2><div class="admin-card"><h3>Add a banner</h3><form class="admin-form" onsubmit="saveBanner(event)"><div class="form-field"><label for="bnHeading">Heading</label><input id="bnHeading" maxlength="80" required></div><div class="form-field"><label for="bnDesc">Description</label><input id="bnDesc" maxlength="200"></div><div class="form-field"><label for="bnLinkType">Link</label><select id="bnLinkType"><option value="none">No link</option><option value="category">Category (slug)</option><option value="product">Product (id)</option><option value="deals">Offers section</option><option value="membership">Membership</option></select></div><div class="form-field"><label for="bnTarget">Link target</label><input id="bnTarget" maxlength="120" placeholder="e.g. fruit"></div><div class="form-field"><label for="bnCta">Button label (optional, shown when the banner has a link)</label><input id="bnCta" maxlength="24" placeholder="e.g. Shop fruit"></div><div class="form-field"><label for="bnStart">Starts</label><input id="bnStart" type="datetime-local"></div><div class="form-field"><label for="bnEnd">Ends</label><input id="bnEnd" type="datetime-local"></div><div class="form-field"><label for="bnOrder">Display order</label><input id="bnOrder" type="number" value="0"></div><div class="form-field"><label for="bnImage">Image (JPEG/PNG/WebP, wide 3:1)</label><input id="bnImage" type="file" accept="image/jpeg,image/png,image/webp" onchange="previewBannerImage(this)"></div><div class="banner-slide" id="bnPreview" hidden aria-label="Banner preview"></div><div><button class="primary-btn">Save banner (disabled)</button></div></form><p class="inline-note">New banners start disabled. Customers see at most 3 enabled banners inside their dates.</p></div><div class="admin-card"><h3>All banners</h3>${(data || []).map(b => `<div class="cart-line"><div class="info"><div class="n">${esc(b.heading)}</div><div class="p">${b.is_enabled ? 'Enabled' : 'Disabled'} · ${istTime(b.starts_at)} → ${istTime(b.ends_at)} · order ${b.sort_order}${b.image_path ? ' · image' : ' · no image'} · link ${esc(b.link_type)}${b.link_target ? ' ' + esc(b.link_target) : ''}</div></div><div class="admin-actions"><button class="small-btn ${b.is_enabled ? 'danger' : ''}" onclick="toggleRow('promo_banners','${b.id}',${!b.is_enabled},'banners')">${b.is_enabled ? 'Disable' : 'Enable'}</button><button class="small-btn danger" onclick="deleteRow('promo_banners','${b.id}','banners')">Delete</button></div></div>`).join('') || '<div class="empty">No banners yet.</div>'}</div>`;
}
async function saveBanner(e) {
  e.preventDefault();
  let image_path = null;
  const file = $('bnImage').files?.[0];
  if (file) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) { notify('Use a JPEG, PNG or WebP image under 2 MB.'); return; }
    image_path = `banners/${crypto.randomUUID()}.${file.type.split('/')[1].replace('jpeg', 'jpg')}`;
    const { error: upErr } = await supabase.storage.from('product-images').upload(image_path, file, { contentType: file.type, upsert: false });
    if (upErr) { adminError(upErr); return; }
  }
  const row = { heading: $('bnHeading').value.trim(), description: $('bnDesc').value.trim() || null, cta_label: $('bnCta').value.trim() || null, link_type: $('bnLinkType').value, link_target: $('bnTarget').value.trim() || null, starts_at: toIso($('bnStart').value), ends_at: toIso($('bnEnd').value), sort_order: Number($('bnOrder').value) || 0, image_path, is_enabled: false };
  const { error } = await supabase.from('promo_banners').insert(row);
  if (error) { adminError(error); return; }
  notify('Banner saved as disabled. Enable it when it is ready.');
  await loadAdminTab('banners');
}
// Shows the chosen image in the banner's real shape before it is uploaded (nothing is saved until Save).
function previewBannerImage(input) {
  const box = $('bnPreview'), file = input.files && input.files[0];
  if (!box) return;
  if (!file) { box.hidden = true; box.innerHTML = ''; return; }
  box.hidden = false;
  box.innerHTML = `<img alt="Banner preview" src="${URL.createObjectURL(file)}"><div class="banner-text"><strong>${esc($('bnHeading').value.trim() || 'Heading')}</strong><span>${esc($('bnDesc').value.trim())}</span></div>`;
}
async function toggleRow(table, id, enable, tab) {
  if (!confirm(enable ? 'Enable this for customers now?' : 'Disable this? Customers will stop seeing it.')) return;
  const { error } = await supabase.from(table).update({ is_enabled: enable, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) { adminError(error); return; }
  await loadAdminTab(tab);
  if (typeof loadExtras === 'function') loadExtras().catch(() => {});
}
async function deleteRow(table, id, tab) {
  if (!confirm('Delete this permanently? This cannot be undone.')) return;
  const { error } = await supabase.from(table).delete().eq('id', id);
  if (error) { adminError(error); return; }
  await loadAdminTab(tab);
}

// ------------------------------------------------------------------ deals
async function adminDeals() {
  const [{ data, error }, opts] = await Promise.all([supabase.from('promo_deals').select('*').order('created_at', { ascending: false }), adminVariantOptions()]);
  if (error) throw error;
  const label = (id) => opts.find(o => o.id === id)?.label || 'Size not active';
  $('adminBody').innerHTML = `<h2>Offers (e.g. ₹1 deals)</h2><div class="admin-card"><h3>Create an offer</h3><form class="admin-form" onsubmit="saveDeal(event)"><div class="form-field"><label for="dlVariant">Size</label>${variantSelect('dlVariant', opts)}</div><div class="form-field"><label for="dlPrice">Offer price (₹)</label><input id="dlPrice" inputmode="decimal" required placeholder="1"></div><div class="form-field"><label for="dlLabel">Badge text (optional)</label><input id="dlLabel" maxlength="60" placeholder="₹1 deal"></div><div class="form-field"><label for="dlStart">Starts</label><input id="dlStart" type="datetime-local" required></div><div class="form-field"><label for="dlEnd">Ends</label><input id="dlEnd" type="datetime-local" required></div><div class="form-field"><label for="dlElig">Who can use it</label><select id="dlElig"><option value="all">Everyone</option><option value="new_customers">First order only</option><option value="members">Members only</option></select></div><div class="form-field"><label for="dlUnits">Units per order at offer price</label><input id="dlUnits" type="number" min="1" max="50" value="1" required></div><div class="form-field"><label for="dlOrders">Orders per customer</label><input id="dlOrders" type="number" min="1" value="1" required></div><div class="form-field"><label for="dlTotal">Total units available (blank = no cap)</label><input id="dlTotal" type="number" min="1"></div><div class="form-field"><label for="dlMin">Minimum order (₹, blank = none)</label><input id="dlMin" inputmode="decimal"></div><div><button class="primary-btn">Save offer (disabled)</button></div></form><p class="inline-note">Offers start disabled and are checked again at checkout on the server: limits, dates and availability are enforced there, never in the browser.</p></div><div class="admin-card"><h3>All offers</h3>${(data || []).map(d => `<div class="cart-line"><div class="info"><div class="n">${esc(label(d.variant_id))}</div><div class="p">${fmt(rupees(d.deal_price_paise))} · ${d.is_enabled ? 'Enabled' : 'Disabled'} · ${istTime(d.starts_at)} → ${istTime(d.ends_at)} · ${d.max_units_per_order}/order · ${d.max_orders_per_customer} order(s)/customer${d.max_total_units ? ` · ${d.max_total_units} total` : ''} · ${esc(d.eligibility)}</div></div><div class="admin-actions"><button class="small-btn ${d.is_enabled ? 'danger' : ''}" onclick="toggleRow('promo_deals','${d.id}',${!d.is_enabled},'deals')">${d.is_enabled ? 'Disable' : 'Enable'}</button></div></div>`).join('') || '<div class="empty">No offers yet.</div>'}</div>`;
}
async function saveDeal(e) {
  e.preventDefault();
  const price = paiseOrNull($('dlPrice').value), min = paiseOrNull($('dlMin').value);
  if (price === null) { notify('Enter the offer price in rupees, e.g. 1.'); return; }
  const row = { variant_id: $('dlVariant').value, deal_price_paise: price, label: $('dlLabel').value.trim() || null, starts_at: toIso($('dlStart').value), ends_at: toIso($('dlEnd').value), eligibility: $('dlElig').value, max_units_per_order: Number($('dlUnits').value), max_orders_per_customer: Number($('dlOrders').value), max_total_units: $('dlTotal').value ? Number($('dlTotal').value) : null, min_order_paise: min ?? 0, is_enabled: false };
  const { error } = await supabase.from('promo_deals').insert(row);
  if (error) { adminError(error); return; }
  notify('Offer saved as disabled.');
  await loadAdminTab('deals');
}

// ------------------------------------------------------------------ free items
async function adminFreeItems() {
  const [{ data, error }, opts] = await Promise.all([supabase.from('promo_free_items').select('*').order('created_at', { ascending: false }), adminVariantOptions()]);
  if (error) throw error;
  const label = (id) => opts.find(o => o.id === id)?.label || 'Size not active';
  $('adminBody').innerHTML = `<h2>Free gifts</h2><div class="admin-card"><h3>Create a free-item campaign</h3><form class="admin-form" onsubmit="saveFreeItem(event)"><div class="form-field"><label for="fiName">Name</label><input id="fiName" maxlength="80" required></div><div class="form-field"><label for="fiVariant">Free size</label>${variantSelect('fiVariant', opts)}</div><div class="form-field"><label for="fiQty">Free quantity</label><input id="fiQty" type="number" min="1" max="5" value="1" required></div><div class="form-field"><label for="fiTrigger">When</label><select id="fiTrigger"><option value="min_subtotal">Basket at least a minimum value</option><option value="with_variant">Basket contains a size</option><option value="campaign">Every order during the campaign</option></select></div><div class="form-field"><label for="fiMin">Minimum basket (₹)</label><input id="fiMin" inputmode="decimal"></div><div class="form-field"><label for="fiTriggerVariant">Qualifying size</label>${variantSelect('fiTriggerVariant', opts).replace(' required', '')}</div><div class="form-field"><label for="fiStart">Starts</label><input id="fiStart" type="datetime-local" required></div><div class="form-field"><label for="fiEnd">Ends</label><input id="fiEnd" type="datetime-local" required></div><div class="form-field"><label for="fiElig">Who can get it</label><select id="fiElig"><option value="all">Everyone</option><option value="new_customers">First order only</option><option value="members">Members only</option></select></div><div class="form-field"><label for="fiPer">Times per customer</label><input id="fiPer" type="number" min="1" value="1" required></div><div class="form-field"><label for="fiTotal">Total gifts available (blank = no cap)</label><input id="fiTotal" type="number" min="1"></div><div><button class="primary-btn">Save campaign (disabled)</button></div></form><p class="inline-note">The free item is added on the server as a ₹0 line only if the free size is available; customers cannot add or change it.</p></div><div class="admin-card"><h3>All campaigns</h3>${(data || []).map(f => `<div class="cart-line"><div class="info"><div class="n">${esc(f.name)}</div><div class="p">${esc(label(f.free_variant_id))} × ${Number(f.free_quantity)} · ${esc(f.trigger_type.replace('_', ' '))}${f.min_subtotal_paise != null ? ' ≥ ' + fmt(rupees(f.min_subtotal_paise)) : ''} · ${f.is_enabled ? 'Enabled' : 'Disabled'} · ${istTime(f.starts_at)} → ${istTime(f.ends_at)} · ${f.max_per_customer}/customer${f.max_total ? ` · ${f.max_total} total` : ''}</div></div><div class="admin-actions"><button class="small-btn ${f.is_enabled ? 'danger' : ''}" onclick="toggleRow('promo_free_items','${f.id}',${!f.is_enabled},'freeitems')">${f.is_enabled ? 'Disable' : 'Enable'}</button></div></div>`).join('') || '<div class="empty">No campaigns yet.</div>'}</div>`;
}
async function saveFreeItem(e) {
  e.preventDefault();
  const trigger = $('fiTrigger').value, min = paiseOrNull($('fiMin').value);
  if (trigger === 'min_subtotal' && min === null) { notify('Enter the minimum basket value.'); return; }
  if (trigger === 'with_variant' && !$('fiTriggerVariant').value) { notify('Choose the qualifying size.'); return; }
  const row = { name: $('fiName').value.trim(), free_variant_id: $('fiVariant').value, free_quantity: Number($('fiQty').value), trigger_type: trigger, min_subtotal_paise: trigger === 'min_subtotal' ? min : null, trigger_variant_id: trigger === 'with_variant' ? $('fiTriggerVariant').value : null, starts_at: toIso($('fiStart').value), ends_at: toIso($('fiEnd').value), eligibility: $('fiElig').value, max_per_customer: Number($('fiPer').value), max_total: $('fiTotal').value ? Number($('fiTotal').value) : null, is_enabled: false };
  const { error } = await supabase.from('promo_free_items').insert(row);
  if (error) { adminError(error); return; }
  notify('Campaign saved as disabled.');
  await loadAdminTab('freeitems');
}

// ------------------------------------------------------------------ memberships
async function adminMemberships() {
  const [{ data: plans, error }, { data: members }, { data: events }] = await Promise.all([
    supabase.from('membership_plans').select('*').order('price_paise'),
    supabase.from('memberships').select('id,user_id,plan_code,status,current_period_start,current_period_end,created_at').order('created_at', { ascending: false }).limit(50),
    supabase.from('payment_webhook_events').select('event_id,event_type,processed,received_at').order('received_at', { ascending: false }).limit(10),
  ]);
  if (error) throw error;
  $('adminBody').innerHTML = `<h2>Memberships</h2><div class="admin-card"><h3>Plans</h3><p class="inline-note">Prices and free deliveries are the confirmed business rules. A plan can be enabled only after its Razorpay plan id is set (Razorpay Test Mode in QA). Only admins can change plans; every change is audited.</p>${(plans || []).map(p => `<div class="cart-line"><div class="info"><div class="n">${esc(p.name)} · ${fmt(rupees(p.price_paise))}</div><div class="p">${p.free_deliveries} free deliveries per ${p.period_days} days · ${p.is_enabled ? 'Enabled' : 'Disabled'} · Razorpay plan: ${p.razorpay_plan_id ? esc(p.razorpay_plan_id) : 'not set'}</div></div><div class="admin-actions"><button class="small-btn" onclick="setPlanId('${p.code}')">Set Razorpay plan id</button><button class="small-btn ${p.is_enabled ? 'danger' : ''}" onclick="togglePlan('${p.code}',${!p.is_enabled},${Boolean(p.razorpay_plan_id)})">${p.is_enabled ? 'Disable' : 'Enable'}</button></div></div>`).join('')}</div><div class="admin-card"><h3>Members (latest 50)</h3>${(members || []).map(m => `<div class="cart-line"><div class="info"><div class="n">${esc(m.plan_code)} · ${esc(m.status)}</div><div class="p">${istTime(m.current_period_start)} → ${istTime(m.current_period_end)} · account ${esc(m.user_id.slice(0, 8))}</div></div></div>`).join('') || '<div class="empty">No memberships yet.</div>'}</div><div class="admin-card"><h3>Latest payment webhooks</h3>${(events || []).map(ev => `<div class="sum-row"><span>${esc(ev.event_type)}</span><span>${ev.processed ? 'processed' : 'stored'} · ${istTime(ev.received_at)}</span></div>`).join('') || '<div class="empty">No webhooks received yet.</div>'}</div>`;
}
async function setPlanId(code) {
  const v = prompt('Razorpay plan id (from the Razorpay dashboard, e.g. plan_XXXX). Leave empty to clear.');
  if (v === null) return;
  const id = v.trim();
  if (id && !/^plan_[A-Za-z0-9]{6,}$/.test(id)) { notify('That does not look like a Razorpay plan id.'); return; }
  const { error } = await supabase.from('membership_plans').update({ razorpay_plan_id: id || null, is_enabled: id ? undefined : false, updated_at: new Date().toISOString() }).eq('code', code);
  if (error) { adminError(error); return; }
  await loadAdminTab('memberships');
}
async function togglePlan(code, enable, hasPlanId) {
  if (enable && !hasPlanId) { notify('Set the Razorpay plan id first.'); return; }
  if (!confirm(enable ? 'Show this plan to customers with a Join button?' : 'Hide the Join button for this plan? Existing members keep their benefits.')) return;
  const { error } = await supabase.from('membership_plans').update({ is_enabled: enable, updated_at: new Date().toISOString() }).eq('code', code);
  if (error) { adminError(error); return; }
  await loadAdminTab('memberships');
}

// ------------------------------------------------------------------ suppliers and purchase orders
async function adminSuppliers() {
  const [{ data: sups, error }, { data: pos }, opts] = await Promise.all([
    supabase.from('suppliers').select('*').order('name'),
    supabase.from('purchase_orders').select('id,po_number,status,supplier_id,created_at,ordered_at,received_at').order('created_at', { ascending: false }).limit(30),
    adminVariantOptions(),
  ]);
  if (error) throw error;
  const supName = (id) => (sups || []).find(s => s.id === id)?.name || '—';
  $('adminBody').innerHTML = `<h2>Suppliers &amp; purchasing</h2><div class="admin-card"><h3>Add a supplier</h3><form class="admin-form" onsubmit="saveSupplier(event)"><div class="form-field"><label for="spName">Name</label><input id="spName" required maxlength="120"></div><div class="form-field"><label for="spContact">Contact person</label><input id="spContact" maxlength="120"></div><div class="form-field"><label for="spPhone">Phone</label><input id="spPhone" maxlength="20"></div><div class="form-field"><label for="spEmail">Email</label><input id="spEmail" type="email"></div><div class="form-field"><label for="spAddress">Address</label><input id="spAddress"></div><div><button class="primary-btn">Save supplier</button></div></form><p class="inline-note">Supplier details are visible only to admins and managers, never to customers or staff apps.</p></div><div class="admin-card"><h3>Suppliers</h3>${(sups || []).map(s => `<div class="cart-line"><div class="info"><div class="n">${esc(s.name)}</div><div class="p">${esc(s.contact_person || '')} ${esc(s.phone || '')} · ${s.is_active ? 'Active' : 'Inactive'}</div></div></div>`).join('') || '<div class="empty">No suppliers yet.</div>'}</div><div class="admin-card"><h3>New purchase order (draft)</h3><form class="admin-form" onsubmit="savePurchaseOrder(event)"><div class="form-field"><label for="poSupplier">Supplier</label><select id="poSupplier" required><option value="">Choose</option>${(sups || []).filter(s => s.is_active).map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('')}</select></div><div class="form-field"><label for="poVariant">Size</label>${variantSelect('poVariant', opts)}</div><div class="form-field"><label for="poQty">Quantity ordered</label><input id="poQty" type="number" min="0.001" step="0.001" required></div><div class="form-field"><label for="poCost">Unit cost (₹)</label><input id="poCost" inputmode="decimal" required></div><div><button class="primary-btn">Create draft</button></div></form></div><div class="admin-card"><h3>Purchase orders</h3>${(pos || []).map(p => `<div class="cart-line"><div class="info"><div class="n">${esc(p.po_number)} · ${esc(supName(p.supplier_id))}</div><div class="p">${esc(p.status.replace('_', ' '))} · created ${istTime(p.created_at)}${p.received_at ? ' · received ' + istTime(p.received_at) : ''}</div></div><div class="admin-actions">${p.status === 'draft' ? `<button class="small-btn" onclick="placePurchaseOrder('${p.id}')">Mark placed</button>` : ''}${['placed', 'partially_received'].includes(p.status) ? `<button class="small-btn" onclick="receivePurchaseOrder('${p.id}')">Receive goods</button>` : ''}</div></div>`).join('') || '<div class="empty">No purchase orders yet.</div>'}</div>`;
}
async function saveSupplier(e) {
  e.preventDefault();
  const { error } = await supabase.from('suppliers').insert({ name: $('spName').value.trim(), contact_person: $('spContact').value.trim() || null, phone: $('spPhone').value.trim() || null, email: $('spEmail').value.trim() || null, address: $('spAddress').value.trim() || null });
  if (error) { adminError(error); return; }
  await loadAdminTab('suppliers');
}
async function savePurchaseOrder(e) {
  e.preventDefault();
  const cost = paiseOrNull($('poCost').value);
  if (cost === null) { notify('Enter the unit cost in rupees.'); return; }
  const po_number = `PO-${taajaTodayIndia().replaceAll('-', '')}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;
  const qty = Number($('poQty').value);
  const { data: po, error } = await supabase.from('purchase_orders').insert({ supplier_id: $('poSupplier').value, po_number, status: 'draft', subtotal_paise: Math.round(cost * qty), created_by: session.user.id }).select('id').single();
  if (error) { adminError(error); return; }
  const { error: itemErr } = await supabase.from('purchase_order_items').insert({ purchase_order_id: po.id, variant_id: $('poVariant').value, quantity_ordered: qty, unit_cost_paise: cost });
  if (itemErr) { adminError(itemErr); return; }
  notify(`Draft ${po_number} created.`);
  await loadAdminTab('suppliers');
}
async function placePurchaseOrder(id) {
  if (!confirm('Mark this purchase order as placed with the supplier?')) return;
  const { error } = await supabase.from('purchase_orders').update({ status: 'placed', ordered_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', id).eq('status', 'draft');
  if (error) { adminError(error); return; }
  await loadAdminTab('suppliers');
}
async function receivePurchaseOrder(id) {
  const { data: items, error } = await supabase.from('purchase_order_items').select('id,quantity_ordered,quantity_received,variant_id').eq('purchase_order_id', id);
  if (error) { adminError(error); return; }
  const lines = [];
  for (const it of items || []) {
    const open = Number(it.quantity_ordered) - Number(it.quantity_received);
    if (open <= 0) continue;
    const v = prompt(`Quantity received now (open: ${open})`, String(open));
    if (v === null) return;
    const q = Number(v);
    if (q > 0) lines.push({ item_id: it.id, quantity: q });
  }
  if (!lines.length) { notify('Nothing to receive.'); return; }
  const { data, error: recErr } = await invokeOps('admin-ops', { action: 'receive_purchase_order', purchase_order_id: id, lines });
  if (recErr || !data?.success) { notify(data?.error || recErr?.message || 'Could not receive goods.'); return; }
  notify(data.result.status === 'received' ? 'All goods received; stock updated.' : 'Partial delivery recorded; stock updated.');
  await loadAdminTab('suppliers');
}

// ------------------------------------------------------------------ support
async function adminSupport() {
  const { data, error } = await supabase.from('support_tickets').select('*').order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  $('adminBody').innerHTML = `<h2>Customer support</h2>${(data || []).map(t => `<div class="admin-card"><div class="section-head"><b>${esc(t.category.replace('_', ' '))}</b><span class="badge-status">${esc(t.status.replace('_', ' '))}</span></div><div>${esc(t.message)}</div><div class="muted">${istTime(t.created_at)}${t.order_id ? ' · order linked' : ''}</div><div class="admin-form"><div class="form-field"><label for="ts-${t.id}">Status</label><select id="ts-${t.id}">${['open', 'in_progress', 'resolved', 'closed'].map(s => `<option value="${s}" ${s === t.status ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select></div><div class="form-field"><label for="tn-${t.id}">Reply to customer</label><input id="tn-${t.id}" maxlength="1000" value="${esc(t.admin_note || '')}"></div><button class="small-btn" onclick="updateTicket('${t.id}')">Save</button></div></div>`).join('') || '<div class="empty">No support requests.</div>'}`;
}
async function updateTicket(id) {
  const { error } = await supabase.from('support_tickets').update({ status: $('ts-' + id).value, admin_note: $('tn-' + id).value.trim() || null, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) { adminError(error); return; }
  notify('Saved.');
}

// ------------------------------------------------------------------ reports
async function adminReports() {
  const since = new Date(Date.now() - 30 * 86400000).toISOString();
  const [{ data: orders, error }, { data: redemptions }, { data: members }] = await Promise.all([
    supabase.from('orders').select('id,status,total_paise,discount_paise,placed_at').gte('placed_at', since),
    supabase.from('promo_redemptions').select('promo_type,quantity,created_at').gte('created_at', since),
    supabase.from('memberships').select('status'),
  ]);
  if (error) throw error;
  const ids = (orders || []).filter(o => !['cancelled', 'refunded'].includes(o.status)).map(o => o.id);
  const { data: items } = ids.length ? await supabase.from('order_items').select('product_name,variant_name,quantity,promo_type').in('order_id', ids) : { data: [] };
  const byStatus = {}; for (const o of orders || []) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
  const delivered = (orders || []).filter(o => o.status === 'delivered');
  const revenue = delivered.reduce((s, o) => s + Number(o.total_paise), 0);
  const top = {}; for (const it of items || []) if (it.promo_type !== 'free_item') { const k = `${it.product_name} · ${it.variant_name}`; top[k] = (top[k] || 0) + Number(it.quantity); }
  const topList = Object.entries(top).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const deals = (redemptions || []).filter(r => r.promo_type === 'deal').reduce((s, r) => s + Number(r.quantity), 0);
  const gifts = (redemptions || []).filter(r => r.promo_type === 'free_item').length;
  const activeMembers = (members || []).filter(m => m.status === 'active').length;
  $('adminBody').innerHTML = `<h2>Reports · last 30 days</h2><div class="admin-card"><div class="sum-row"><span>Orders placed</span><b>${(orders || []).length}</b></div>${Object.entries(byStatus).map(([s, n]) => `<div class="sum-row"><span>${esc(s.replaceAll('_', ' '))}</span><span>${n}</span></div>`).join('')}<div class="sum-row"><span>Delivered revenue</span><b>${fmt(rupees(revenue))}</b></div><div class="sum-row"><span>Average delivered order</span><span>${delivered.length ? fmt(rupees(Math.round(revenue / delivered.length))) : '—'}</span></div><div class="sum-row"><span>Offer units sold</span><span>${deals}</span></div><div class="sum-row"><span>Free gifts given</span><span>${gifts}</span></div><div class="sum-row"><span>Active members</span><span>${activeMembers}</span></div></div><div class="admin-card"><h3>Top 10 items (not cancelled)</h3>${topList.map(([k, q]) => `<div class="sum-row"><span>${esc(k)}</span><span>${q}</span></div>`).join('') || '<div class="empty">No orders in this period.</div>'}</div>`;
}

// ------------------------------------------------------------------ free item offers for all customers (21 Nov 2026)
// Admin chooses which products are offered free (one per prepaid order, chosen by the customer). New offers start
// disabled; every change is audited by a database trigger; checkout re-validates the offer on the server.
let foEditId = null;
async function adminFreeOffers() {
  const { data: offers, error } = await supabase.from('free_offers').select('*').order('sort_order').order('created_at', { ascending: false });
  if (error) throw error;
  // 28 Nov: optional dates and Cash on Delivery per offer, shown only when the database has those columns.
  const probe = await supabase.from('free_offers').select('cod_allowed').limit(1);
  window.__foHasWindow = !probe.error;
  const name = (vid) => { const v = currentVariant(vid); return v ? `${v.product.name} · ${v.name}` : 'A size that is no longer sold'; };
  const winText = (o) => window.__foHasWindow ? ` · ${o.starts_at || o.ends_at ? `${o.starts_at ? 'from ' + istTime(o.starts_at) : ''}${o.ends_at ? ' until ' + istTime(o.ends_at) : ''}` : 'no end date'} · ${o.cod_allowed ? 'COD allowed' : 'online payment only'}` : '';
  $('adminBody').innerHTML = `<h2>Free item offers</h2><div class="admin-card"><h3 id="foFormTitle">Add a free item offer</h3><p class="inline-note">Customers can add ONE of the enabled offers to their basket for free. By default it is available only with online payment (Cash on Delivery is not offered while a free item is chosen, unless you allow it below) and is checked again on the server at checkout. Catalogue prices are not changed. New offers are saved disabled.</p>
<form class="admin-form" onsubmit="saveFreeOffer(event)">
<div class="form-field"><label for="foTitle">Title shown to customers</label><input id="foTitle" maxlength="60" required placeholder="e.g. Free lemons"></div>
<div class="form-field"><label for="foDesc">Short description (optional)</label><input id="foDesc" maxlength="160"></div>
<div class="form-field"><label for="foProdQ">Product</label><input id="foProdQ" autocomplete="off" placeholder="Search the catalogue" oninput="foRenderProducts()"><select id="foProduct" size="5" onchange="foRenderSizes()"></select></div>
<div class="form-field"><label for="foSize">Size</label><select id="foSize"></select></div>
<div class="form-field"><label for="foQty">Quantity given free</label><input id="foQty" type="number" min="1" max="10" step="1" value="1"></div>
<div class="form-field"><label for="foImage">Image</label><select id="foImage"><option value="">Product photo</option></select></div>
<div class="form-field"><label for="foSort">Display order (lower first)</label><input id="foSort" type="number" step="1" value="0"></div>
${window.__foHasWindow ? `<div class="form-field"><label for="foStart">Starts (optional)</label><input id="foStart" type="datetime-local"></div><div class="form-field"><label for="foEnd">Ends (optional)</label><input id="foEnd" type="datetime-local"></div><div class="form-field"><label><input id="foCod" type="checkbox"> Also allow Cash on Delivery with this offer</label></div>` : ''}
<div><button class="primary-btn" id="foSaveBtn">Save as disabled</button> <button class="ghost-btn" type="button" onclick="resetFreeOfferForm()">Clear</button></div><div id="foMsg" aria-live="polite"></div></form></div>
<div class="admin-card"><h3>All offers</h3>${(offers || []).map(o => `<div class="cart-line"><div class="info"><div class="n">${esc(o.title)} · ${o.is_enabled ? 'Enabled' : 'Disabled'}</div><div class="p">${esc(name(o.variant_id))} × ${Number(o.quantity)}${o.description ? ' · ' + esc(o.description) : ''}${winText(o)}</div></div><button class="small-btn" type="button" onclick="editFreeOffer('${esc(o.id)}')">Edit</button> <button class="small-btn" type="button" onclick="toggleFreeOffer('${esc(o.id)}', ${!o.is_enabled})">${o.is_enabled ? 'Disable' : 'Enable'}</button></div>`).join('') || '<div class="empty">No free item offers yet.</div>'}</div>`;
  window.__freeOffers = offers || [];
  foEditId = null;
  foRenderProducts();
}
function foRenderProducts(selectedProductId) {
  const sel = $('foProduct'); if (!sel) return;
  const q = ($('foProdQ')?.value || '').trim().toLowerCase();
  const list = products.filter(p => p.variants.length && (!q || p.name.toLowerCase().includes(q) || p.id === selectedProductId)).slice(0, 60);
  sel.innerHTML = list.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  if (selectedProductId) sel.value = selectedProductId; else if (sel.options.length) sel.selectedIndex = 0;
  foRenderSizes();
}
async function foRenderSizes(selectedVariantId, selectedImage) {
  const p = currentProduct($('foProduct')?.value), sel = $('foSize'), img = $('foImage'); if (!sel) return;
  sel.innerHTML = p ? p.variants.map(v => `<option value="${esc(v.id)}">${esc(v.name)} (${fmt(rupees(v.price_paise))})${v.in_stock ? '' : ' · unavailable'}</option>`).join('') : '';
  if (selectedVariantId) sel.value = selectedVariantId;
  if (!img) return;
  img.innerHTML = '<option value="">Product photo</option>';
  if (!p) return;
  const { data } = await supabase.from('product_images').select('storage_path,alt_text,is_primary').eq('product_id', p.id).order('sort_order');
  img.innerHTML = '<option value="">Product photo</option>' + (data || []).map((x, i) => `<option value="${esc(x.storage_path)}">${esc(x.alt_text || ('Photo ' + (i + 1)))}${x.is_primary ? ' (main)' : ''}</option>`).join('');
  if (selectedImage) img.value = selectedImage;
}
async function saveFreeOffer(e) {
  e.preventDefault();
  const msg = $('foMsg'), qty = Number($('foQty').value), variant = $('foSize').value;
  if (!variant) { msg.innerHTML = '<div class="msg err">Choose a product and size.</div>'; return; }
  if (!Number.isInteger(qty) || qty < 1 || qty > 10) { msg.innerHTML = '<div class="msg err">Quantity must be a whole number from 1 to 10.</div>'; return; }
  const row = { title: $('foTitle').value.trim(), description: $('foDesc').value.trim() || null, variant_id: variant, quantity: qty,
    image_path: $('foImage').value || null, sort_order: Number($('foSort').value) || 0, updated_at: new Date().toISOString() };
  if (!row.title) { msg.innerHTML = '<div class="msg err">Enter a title.</div>'; return; }
  if (window.__foHasWindow) {
    row.starts_at = toIso($('foStart').value); row.ends_at = toIso($('foEnd').value); row.cod_allowed = $('foCod').checked;
    if (row.starts_at && row.ends_at && row.ends_at <= row.starts_at) { msg.innerHTML = '<div class="msg err">The end must be after the start.</div>'; return; }
  }
  const res = foEditId ? await supabase.from('free_offers').update(row).eq('id', foEditId) : await supabase.from('free_offers').insert({ ...row, is_enabled: false });
  if (res.error) { msg.innerHTML = `<div class="msg err">${esc(res.error.message)}</div>`; return; }
  const was = foEditId; await adminFreeOffers();
  $('foMsg').innerHTML = `<div class="msg ok">${was ? 'Offer updated.' : 'Offer saved as disabled. Enable it when it is ready.'}</div>`;
}
async function editFreeOffer(id) {
  const o = (window.__freeOffers || []).find(x => x.id === id); if (!o) return;
  foEditId = id;
  $('foTitle').value = o.title; $('foDesc').value = o.description || ''; $('foQty').value = o.quantity; $('foSort').value = o.sort_order || 0;
  const local = (ts) => { if (!ts) return ''; const d = new Date(ts); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
  if (window.__foHasWindow) { $('foStart').value = local(o.starts_at); $('foEnd').value = local(o.ends_at); $('foCod').checked = !!o.cod_allowed; }
  const v = currentVariant(o.variant_id);
  $('foProdQ').value = '';
  foRenderProducts(v?.product.id);
  await foRenderSizes(o.variant_id, o.image_path || '');
  $('foFormTitle').textContent = 'Edit offer: ' + o.title; $('foSaveBtn').textContent = 'Save changes';
  $('foTitle').scrollIntoView?.({ behavior: 'smooth', block: 'center' });
}
function resetFreeOfferForm() { foEditId = null; loadAdminTab('freeoffers'); }
async function toggleFreeOffer(id, enable) {
  if (!confirm(enable ? 'Enable this free item offer for all customers?' : 'Disable this offer? Customers can no longer choose it.')) return;
  const { error } = await supabase.from('free_offers').update({ is_enabled: enable, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) { notify(error.message); return; }
  await adminFreeOffers();
}

Object.assign(window, { saveFreeOffer, editFreeOffer, resetFreeOfferForm, toggleFreeOffer, foRenderProducts, foRenderSizes });
Object.assign(window, { saveBanner, toggleRow, deleteRow, saveDeal, saveFreeItem, setPlanId, togglePlan, saveSupplier, savePurchaseOrder, placePurchaseOrder, receivePurchaseOrder, updateTicket });

// ------------------------------------------------------------------ coupons (launch build 21 Nov 2026)
// Validation and discounts happen only on the server (check_coupon / create_order_from_cart_v3). New coupons are
// saved DISABLED; enabling asks for confirmation; every change is audited by a database trigger. Coupons are never
// deleted here (switch them off instead), so order history keeps its coupon records.
let couponEditId = null;
// Status as customers experience it: an enabled coupon outside its dates is not usable, so say so.
function couponStatusLabel(c, now = Date.now()) {
  if (!c.is_active) return 'Disabled';
  if (c.expires_at && now >= Date.parse(c.expires_at)) return 'Expired (enabled, but past its end date)';
  if (c.starts_at && now < Date.parse(c.starts_at)) return 'Scheduled (enabled, starts later)';
  return 'Enabled';
}
async function adminCoupons() {
  const [{ data: coupons, error }, { data: cats }, { data: reds }] = await Promise.all([
    supabase.from('coupons').select('*').order('created_at', { ascending: false }),
    supabase.from('categories').select('id,name').order('name'),
    supabase.from('coupon_redemptions').select('coupon_id,order_id,discount_paise'),
  ]);
  if (error) throw error;
  const orderIds = [...new Set((reds || []).map(x => x.order_id).filter(Boolean))];
  const { data: live } = orderIds.length ? await supabase.from('orders').select('id,status').in('id', orderIds) : { data: [] };
  const liveIds = new Set((live || []).filter(o => !['cancelled', 'refunded'].includes(o.status)).map(o => o.id));
  const uses = (id) => (reds || []).filter(x => x.coupon_id === id && liveIds.has(x.order_id)).length;
  const catOpts = (cats || []).map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  const rule = (c) => [c.discount_type === 'percentage' ? `${c.discount_value}% off${c.max_discount_paise ? ' up to ' + fmt(rupees(c.max_discount_paise)) : ''}` : `${fmt(rupees(c.discount_value))} off`,
    c.min_order_paise ? 'min order ' + fmt(rupees(c.min_order_paise)) : 'no minimum', c.usage_limit ? `${c.usage_limit} uses in total` : 'no total limit',
    c.per_user_limit ? `${c.per_user_limit} per customer` : 'no per-customer limit', c.first_order_only ? 'first order only' : '', c.allow_with_offers ? 'can combine with offers' : 'not with ₹1 offers',
    c.eligible_category_ids?.length ? 'only: ' + c.eligible_category_ids.map(id => (cats || []).find(x => x.id === id)?.name || 'category').join(', ') : '',
    c.starts_at ? 'from ' + istTime(c.starts_at) : '', c.expires_at ? 'until ' + istTime(c.expires_at) : ''].filter(Boolean).join(' · ');
  $('adminBody').innerHTML = `<h2>Coupons</h2><div class="admin-card"><h3 id="cpFormTitle">Create a coupon</h3><p class="inline-note">Coupons are checked and applied by the server at checkout: one coupon per order, never more than the items' value, delivery is not discounted. New coupons are saved disabled.</p>
<form class="admin-form" onsubmit="saveCoupon(event)">
<div class="form-field"><label for="cpCode">Code</label><input id="cpCode" required maxlength="30" pattern="[A-Za-z0-9-]{3,30}" placeholder="e.g. FRESH50" autocapitalize="characters"></div>
<div class="form-field"><label for="cpDesc">Description (shown to customers)</label><input id="cpDesc" maxlength="120"></div>
<div class="form-field"><label for="cpType">Discount type</label><select id="cpType"><option value="flat">Fixed amount (₹)</option><option value="percentage">Percentage (%)</option></select></div>
<div class="form-field"><label for="cpValue">Discount (₹ for fixed, % for percentage)</label><input id="cpValue" inputmode="decimal" required></div>
<div class="form-field"><label for="cpMax">Maximum discount for percentage (₹, optional)</label><input id="cpMax" inputmode="decimal"></div>
<div class="form-field"><label for="cpMin">Minimum order (₹)</label><input id="cpMin" inputmode="decimal" value="0"></div>
<div class="form-field"><label for="cpTotal">Total uses allowed (optional)</label><input id="cpTotal" type="number" min="1" step="1"></div>
<div class="form-field"><label for="cpPerUser">Uses per customer (optional)</label><input id="cpPerUser" type="number" min="1" step="1"></div>
<div class="form-field"><label for="cpStart">Starts (optional)</label><input id="cpStart" type="datetime-local"></div>
<div class="form-field"><label for="cpEnd">Expires (optional)</label><input id="cpEnd" type="datetime-local"></div>
<div class="form-field"><label for="cpCats">Only for these categories (optional; none = all items)</label><select id="cpCats" multiple size="4">${catOpts}</select></div>
<div class="pay-option"><input type="checkbox" id="cpFirst"><label for="cpFirst">First order only</label></div>
<div class="pay-option"><input type="checkbox" id="cpOffers"><label for="cpOffers">Can be combined with ₹1 offers</label></div>
<div><button class="primary-btn" id="cpSaveBtn">Save as disabled</button> <button class="ghost-btn" type="button" onclick="resetCouponForm()">Clear</button></div></form></div>
<div class="admin-card"><h3>All coupons</h3>${(coupons || []).map(c => `<div class="cart-line"><div class="info"><div class="n">${esc(c.code)} · ${couponStatusLabel(c)}</div><div class="p">${esc(rule(c))}</div>${c.description ? `<div class="p">${esc(c.description)}</div>` : ''}<div class="p">Used on ${uses(c.id)} active order${uses(c.id) === 1 ? '' : 's'}</div></div><div class="admin-actions"><button class="small-btn" type="button" onclick="editCoupon('${esc(c.id)}')">Edit</button><button class="small-btn ${c.is_active ? 'danger' : ''}" type="button" onclick="toggleCoupon('${esc(c.id)}',${!c.is_active})">${c.is_active ? 'Disable' : 'Enable'}</button></div></div>`).join('') || '<div class="empty">No coupons yet.</div>'}</div>`;
  window.__coupons = coupons || [];
}
function couponRowFromForm() {
  const type = $('cpType').value, raw = $('cpValue').value.trim();
  const value = type === 'percentage' ? Number(raw) : paiseOrNull(raw);
  if (!value || value <= 0 || (type === 'percentage' && (!Number.isInteger(value) || value > 100))) return { error: type === 'percentage' ? 'Enter a whole percentage from 1 to 100.' : 'Enter the discount in rupees, e.g. 50.' };
  const code = $('cpCode').value.trim().toUpperCase();
  if (!/^[A-Z0-9-]{3,30}$/.test(code)) return { error: 'Use 3–30 letters, numbers or hyphens for the code.' };
  const cats = [...$('cpCats').selectedOptions].map(o => o.value);
  return { row: { code, description: $('cpDesc').value.trim() || null, discount_type: type, discount_value: value,
    max_discount_paise: type === 'percentage' ? paiseOrNull($('cpMax').value) : null, min_order_paise: paiseOrNull($('cpMin').value) ?? 0,
    usage_limit: $('cpTotal').value ? Number($('cpTotal').value) : null, per_user_limit: $('cpPerUser').value ? Number($('cpPerUser').value) : null,
    starts_at: toIso($('cpStart').value), expires_at: toIso($('cpEnd').value), eligible_category_ids: cats.length ? cats : null,
    first_order_only: $('cpFirst').checked, allow_with_offers: $('cpOffers').checked, updated_at: new Date().toISOString() } };
}
async function saveCoupon(e) {
  e.preventDefault();
  const { row, error: formError } = couponRowFromForm();
  if (formError) { notify(formError); return; }
  const res = couponEditId ? await supabase.from('coupons').update(row).eq('id', couponEditId) : await supabase.from('coupons').insert({ ...row, is_active: false });
  if (res.error) { notify(/duplicate key/.test(res.error.message) ? 'That code is already used by another coupon.' : res.error.message); return; }
  notify(couponEditId ? 'Coupon updated.' : 'Coupon saved as disabled. Enable it when it is ready.');
  couponEditId = null;
  await loadAdminTab('coupons');
}
function editCoupon(id) {
  const c = (window.__coupons || []).find(x => x.id === id); if (!c) return;
  couponEditId = id;
  $('cpCode').value = c.code; $('cpDesc').value = c.description || ''; $('cpType').value = c.discount_type;
  $('cpValue').value = c.discount_type === 'percentage' ? c.discount_value : (c.discount_value / 100).toFixed(2);
  $('cpMax').value = c.max_discount_paise ? (c.max_discount_paise / 100).toFixed(2) : ''; $('cpMin').value = ((c.min_order_paise || 0) / 100).toFixed(2);
  $('cpTotal').value = c.usage_limit || ''; $('cpPerUser').value = c.per_user_limit || '';
  const local = (ts) => { if (!ts) return ''; const d = new Date(ts); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); }; // same local-time convention as toIso
  $('cpStart').value = local(c.starts_at); $('cpEnd').value = local(c.expires_at);
  [...$('cpCats').options].forEach(o => { o.selected = (c.eligible_category_ids || []).includes(o.value); });
  $('cpFirst').checked = !!c.first_order_only; $('cpOffers').checked = !!c.allow_with_offers;
  $('cpFormTitle').textContent = 'Edit coupon ' + c.code; $('cpSaveBtn').textContent = 'Save changes';
  $('cpCode').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
function resetCouponForm() { couponEditId = null; loadAdminTab('coupons'); }
async function toggleCoupon(id, enable) {
  if (!confirm(enable ? 'Enable this coupon for customers now?' : 'Disable this coupon? Customers will no longer be able to use it.')) return;
  const { error } = await supabase.from('coupons').update({ is_active: enable, updated_at: new Date().toISOString() }).eq('id', id);
  if (error) { adminError(error); return; }
  await loadAdminTab('coupons');
}

// ------------------------------------------------------------------ 28 Nov 2026: stock & delivery controls, rider batches
// Switches are written under the existing admin policies and audited by database triggers; checkout enforces them on the
// server (stock reservation, instant/next-day per product, bargain switches). Rider batches go through admin-ops.
const CONTROLS_MIGRATION = '20261128100000_inventory_delivery_controls';
const controlsMissing = () => `<div class="msg err">These controls need the database update <b>${CONTROLS_MIGRATION}</b>, which has not been applied to this environment yet.</div>`;
ADMIN_TABS.push(['controls', 'Stock & delivery'], ['dispatch', 'Rider batches']);
ADMIN_EXTRA_TABS.controls = adminControls;
ADMIN_EXTRA_TABS.dispatch = adminDispatch;

async function adminControls() {
  const [{ data: prods, error }, { data: vars }, { data: settings }] = await Promise.all([
    supabase.from('products').select('*').order('name'),
    supabase.from('product_variants').select('*').eq('is_active', true).order('sort_order'),
    supabase.from('store_settings').select('key,value').eq('key', 'bargain_enabled'),
  ]);
  if (error) throw error;
  if (!(prods || []).length || !('instant_delivery_enabled' in prods[0])) { $('adminBody').innerHTML = `<h2>Stock & delivery</h2>${controlsMissing()}`; return; }
  const ids = (vars || []).map(v => v.id);
  const { data: inv } = ids.length ? await supabase.from('inventory').select('*').in('variant_id', ids) : { data: [] };
  const globalOn = (settings || [])[0]?.value?.value !== false;
  const q = (window.__ctlQuery || '').toLowerCase();
  const list = (prods || []).filter(p => !q || p.name.toLowerCase().includes(q));
  const stockOf = (vid) => (inv || []).find(x => x.variant_id === vid) || { quantity_on_hand: 0, quantity_reserved: 0, low_stock_threshold: 0 };
  $('adminBody').innerHTML = `<h2>Stock & delivery</h2>
<div class="admin-card"><h3>Bargaining</h3><label class="ctl-row"><input type="checkbox" id="ctlBargainGlobal" ${globalOn ? 'checked' : ''} onchange="setBargainGlobal(this.checked)"> Bargaining is <b>${globalOn ? 'ON' : 'OFF'}</b> for the whole store</label><p class="inline-note">When off, customers cannot send new bulk offers (the server refuses them). Each product can also be switched off below.</p></div>
<div class="admin-card"><h3>Products</h3><p class="inline-note"><b>Instant</b> = same-day delivery, <b>Next day</b> = scheduled delivery. They are independent: switching one off never changes the other, and checkout refuses a delivery type a product does not allow. <b>Track stock</b> makes checkout reserve stock for that size and refuse orders above the available quantity; untracked sizes stay supplier-fulfilled as today. Add or reduce stock in the Inventory tab.</p>
<div class="form-field"><label for="ctlSearch">Find product</label><input id="ctlSearch" value="${esc(window.__ctlQuery || '')}" placeholder="Search" oninput="window.__ctlQuery=this.value;clearTimeout(window.__ctlT);window.__ctlT=setTimeout(()=>loadAdminTab('controls'),300)"></div>
${list.map(p => `<div class="cart-line ctl-product"><div class="info"><div class="n">${esc(p.name)}${p.is_active ? '' : ' · hidden'}</div>
<div class="ctl-switches"><label><input type="checkbox" ${p.instant_delivery_enabled ? 'checked' : ''} onchange="setProductControl('${esc(p.id)}','instant_delivery_enabled',this.checked)"> ⚡ Instant</label>
<label><input type="checkbox" ${p.next_day_delivery_enabled ? 'checked' : ''} onchange="setProductControl('${esc(p.id)}','next_day_delivery_enabled',this.checked)"> 📅 Next day</label>
<label><input type="checkbox" ${p.bargain_enabled ? 'checked' : ''} onchange="setProductControl('${esc(p.id)}','bargain_enabled',this.checked)"> 🤝 Bargain</label></div>
${(vars || []).filter(v => v.product_id === p.id).map(v => { const s = stockOf(v.id), avail = Number(s.quantity_on_hand) - Number(s.quantity_reserved);
  return `<div class="p ctl-size"><b>${esc(v.name)}</b> · Total ${Number(s.quantity_on_hand)} · Reserved ${Number(s.quantity_reserved)} · Available <b>${avail}</b>${v.track_stock && Number(s.low_stock_threshold) > 0 && avail <= Number(s.low_stock_threshold) ? ' · <span class="badge badge-low">Low</span>' : ''}
<label><input type="checkbox" ${v.track_stock ? 'checked' : ''} onchange="setTrackStock('${esc(v.id)}',this.checked)"> Track stock</label>
<label>Low-stock warning at <input type="number" min="0" step="1" style="width:5rem" value="${Number(s.low_stock_threshold) || 0}" onchange="setLowStock('${esc(v.id)}',this.value)"></label></div>`; }).join('')}
</div></div>`).join('') || '<div class="empty">No products match.</div>'}</div>`;
}
async function setBargainGlobal(on) {
  if (!confirm(on ? 'Turn bargaining ON for the whole store?' : 'Turn bargaining OFF for the whole store? Customers will not be able to send new offers.')) { await adminControls(); return; }
  const { error } = await supabase.from('store_settings').upsert({ key: 'bargain_enabled', value: { value: on }, is_public: true, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) { notify(error.message); }
  await adminControls();
}
async function setProductControl(id, column, on) {
  const { error } = await supabase.from('products').update({ [column]: on }).eq('id', id);
  if (error) { notify(error.message); await adminControls(); return; }
  notify('Saved.');
}
async function setTrackStock(variantId, on) {
  if (on && !confirm('Track stock for this size? Checkout will refuse orders above the available quantity (add stock in the Inventory tab first).')) { await adminControls(); return; }
  const { error } = await supabase.from('product_variants').update({ track_stock: on }).eq('id', variantId);
  if (error) { notify(error.message); }
  await adminControls();
}
async function setLowStock(variantId, raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) { notify('Enter 0 or more.'); return; }
  const { data: row } = await supabase.from('inventory').select('variant_id').eq('variant_id', variantId).maybeSingle();
  const res = row ? await supabase.from('inventory').update({ low_stock_threshold: n }).eq('variant_id', variantId)
    : await supabase.from('inventory').insert({ variant_id: variantId, quantity_on_hand: 0, quantity_reserved: 0, low_stock_threshold: n });
  if (res.error) { notify(res.error.message); return; }
  notify('Low-stock warning saved.');
}

let dispatchSelected = new Set();
async function adminDispatch() {
  const me = session?.user?.id;
  const [{ data: staff }, { data: packed }, { data: active }, wl] = await Promise.all([
    supabase.from('delivery_staff').select('id,user_id,display_name,is_active,is_available').eq('is_active', true).order('display_name'),
    supabase.from('orders').select('id,order_number,delivery_date,delivery_type,total_paise,delivery_address_snapshot').eq('status', 'packed').order('delivery_date').limit(200),
    supabase.from('delivery_assignments').select('order_id,status,delivery_staff_id,orders(order_number)').in('status', ['assigned', 'accepted', 'picked_up']),
    supabase.rpc('admin_rider_workload'),
  ]);
  if (wl.error && /admin_rider_workload/.test(wl.error.message || '')) { $('adminBody').innerHTML = `<h2>Rider batches</h2>${controlsMissing()}`; return; }
  const busy = new Set((active || []).map(a => a.order_id));
  const free = (packed || []).filter(o => !busy.has(o.id));
  dispatchSelected = new Set([...dispatchSelected].filter(id => free.some(o => o.id === id)));
  const mine = (staff || []).find(s => s.user_id === me);
  const myRun = mine ? (active || []).filter(a => a.delivery_staff_id === mine.id) : [];
  const area = (o) => esc(o.delivery_address_snapshot?.area || o.delivery_address_snapshot?.address_line1 || '');
  $('adminBody').innerHTML = `<h2>Rider batches</h2>
<div class="admin-card"><h3>Rider workload</h3>${(wl.data || []).map(r => `<div class="cart-line"><div class="info"><div class="n">${esc(r.display_name)}${r.is_available ? '' : ' · unavailable'}</div><div class="p">Assigned ${r.assigned} · Accepted ${r.accepted} · Picked up ${r.picked_up}</div></div></div>`).join('') || '<div class="empty">No active riders.</div>'}</div>
<div class="admin-card"><h3>Packed orders waiting for a rider (${free.length})</h3><p class="inline-note">Select up to 20 for one rider, or up to 10 for your own self-pickup run. Orders already assigned are not listed and cannot be assigned twice; the whole batch is saved together or not at all, and each order is recorded in the audit log.</p>
${free.map(o => `<label class="cart-line"><input type="checkbox" ${dispatchSelected.has(o.id) ? 'checked' : ''} onchange="toggleDispatch('${esc(o.id)}',this.checked)"><div class="info"><div class="n">${esc(o.order_number)}</div><div class="p">${esc(o.delivery_date || '')} · ${o.delivery_type === 'same_day' ? 'Instant' : 'Next day'} · ${fmt(rupees(o.total_paise))}${area(o) ? ' · ' + area(o) : ''}</div></div></label>`).join('') || '<div class="empty">No packed orders are waiting.</div>'}
<div class="admin-form"><div class="form-field"><label for="dispatchRider">Rider</label><select id="dispatchRider"><option value="">Choose rider</option>${(staff || []).map(s => `<option value="${esc(s.id)}">${esc(s.display_name)}</option>`).join('')}</select></div></div>
<div class="admin-actions"><button class="primary-btn" onclick="assignBatch(false)">Assign selected to rider (<span id="dispatchCount">${dispatchSelected.size}</span>)</button>${mine ? '<button class="small-btn" onclick="assignBatch(true)">Add selected to my self-pickup</button>' : ''}</div>
${mine ? '' : '<p class="inline-note">Self-pickup needs your account to have a delivery profile (invite yourself as delivery staff in the Delivery tab).</p>'}</div>
${mine ? `<div class="admin-card"><h3>My self-pickup run (${myRun.length})</h3>${myRun.map(a => { const num = a.orders?.order_number || (packed || []).find(x => x.id === a.order_id)?.order_number; return `<div class="cart-line"><div class="info"><div class="n">${esc(num || a.order_id)}</div><div class="p">${esc(a.status.replace('_', ' '))}</div></div></div>`; }).join('') || '<div class="empty">Nothing in your run.</div>'}<p class="inline-note">Complete each order one by one from <button class="small-btn" onclick="openDeliveries()">My deliveries</button> (pick up, then delivered).</p></div>` : ''}`;
}
function toggleDispatch(id, on) { if (on) dispatchSelected.add(id); else dispatchSelected.delete(id); const c = $('dispatchCount'); if (c) c.textContent = dispatchSelected.size; }
async function assignBatch(self) {
  const ids = [...dispatchSelected], max = self ? 10 : 20;
  if (!ids.length || ids.length > max) { notify(`Select 1 to ${max} orders.`); return; }
  let staffId = $('dispatchRider')?.value;
  if (self) { const { data } = await supabase.from('delivery_staff').select('id').eq('user_id', session?.user?.id).maybeSingle(); staffId = data?.id; }
  if (!staffId) { notify('Choose a rider.'); return; }
  if (!confirm(self ? `Add ${ids.length} orders to your self-pickup run?` : `Assign ${ids.length} orders to this rider?`)) return;
  const { data, error } = await invokeOps('admin-ops', { action: 'assign_delivery_batch', delivery_staff_id: staffId, order_ids: ids, self_pickup: self });
  if (error || !data?.success) { notify(data?.error || error?.message || 'The orders could not be assigned.'); return; }
  dispatchSelected = new Set();
  notify(`${data.result.assigned} orders assigned.`);
  await adminDispatch();
}
Object.assign(window, { setBargainGlobal, setProductControl, setTrackStock, setLowStock, toggleDispatch, assignBatch });

// ---- 3 Dec 2026: Zone Admin (own zone only) and Super Admin zone management ------------------------------------------
// A Zone Admin sees only the tabs below. What they can read and change is enforced by the database (RLS on orders,
// order lines and slots; admin_update_order_status and zone_submit_price_change check the zone) and by admin-ops,
// so these screens are a convenience, not the safeguard.
const ZONE_ADMIN_TABS = [['zoneorders', 'Zone orders'], ['zoneslots', 'Delivery slots'], ['zoneprices', 'Price requests']];
ADMIN_TABS.push(['zoneadmins', 'Zone Admins']);
let adminZoneMode = false, zoneAdminZone = null, zoneOrderFilter = 'open', zoneAdminNames = {};
const ZONE_NEXT = { pending: ['confirmed', 'cancelled'], confirmed: ['processing', 'cancelled'], processing: ['packed', 'cancelled'], packed: ['out_for_delivery', 'cancelled'], out_for_delivery: ['delivered'] };
const zoneLabel = (id) => zoneAdminNames[id] || (zones.find((z) => z.id === id) || {}).name || 'Your zone';
function zonePicker(tab) {
  if (zoneAdminZones.length < 2) return `<p class="muted">Zone: <b>${esc(zoneLabel(zoneAdminZone))}</b></p>`;
  return `<div class="form-field" style="max-width:260px"><label for="zonePick">Zone</label><select id="zonePick" onchange="setZoneAdminZone(this.value,'${tab}')">${zoneAdminZones.map((z) => `<option value="${esc(z)}" ${z === zoneAdminZone ? 'selected' : ''}>${esc(zoneLabel(z))}</option>`).join('')}</select></div>`;
}
function setZoneAdminZone(z, tab) { if (zoneAdminZones.includes(z)) { zoneAdminZone = z; loadAdminTab(tab); } }
async function openZoneAdmin() {
  if (!zoneAdminZones.length) { notify('Admin access required.'); return; }
  adminZoneMode = true;
  if (!zoneAdminZones.includes(zoneAdminZone)) zoneAdminZone = zoneAdminZones[0];
  const { data } = await supabase.from('delivery_zones').select('id,name').in('id', zoneAdminZones);
  zoneAdminNames = Object.fromEntries((data || []).map((z) => [z.id, z.name]));
  $('adminIdentity').textContent = `${session.user.email || ''} · Zone Admin`;
  $('adminOverlay').classList.add('open');
  loadAdminTab('zoneorders');
}
function setZoneOrderFilter(f) { zoneOrderFilter = f; loadAdminTab('zoneorders'); }
async function adminZoneOrders() {
  let q = supabase.from('orders').select('id,order_number,status,payment_status,payment_method,total_paise,delivery_type,delivery_date,placed_at,delivery_address_snapshot,customer_note').eq('delivery_zone_id', zoneAdminZone);
  if (zoneOrderFilter === 'open') q = q.not('status', 'in', '(delivered,cancelled,refunded)');
  const { data: orders, error } = await q.order('placed_at', { ascending: false }).limit(100);
  if (error) throw error;
  const ids = (orders || []).map((o) => o.id);
  const { data: items } = ids.length ? await supabase.from('order_items').select('order_id,product_name,variant_name,quantity,fulfilment_status').in('order_id', ids) : { data: [] };
  $('adminBody').innerHTML = `<h2>Zone orders (${orders?.length || 0})</h2>${zonePicker('zoneorders')}<div class="admin-mode-tabs" role="tablist">${[['open', 'Open'], ['all', 'All']].map(([f, l]) => `<button type="button" class="small-btn${zoneOrderFilter === f ? ' primary-btn' : ''}" role="tab" aria-selected="${zoneOrderFilter === f}" onclick="setZoneOrderFilter('${f}')">${l}</button>`).join('')}</div><p class="inline-note">You see only this zone's orders. Online orders are confirmed after payment. A paid order can only be cancelled by a Super Admin, because a refund is needed.</p>${(orders || []).map((o) => {
    const a = o.delivery_address_snapshot || {}, next = ZONE_NEXT[o.status] || [];
    return `<div class="admin-card"><div class="section-head"><b>${esc(o.order_number)}</b><span class="badge-status">${esc(String(o.status).replaceAll('_', ' '))}</span></div><div class="muted">${new Date(o.placed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} · <b>${o.delivery_type === 'same_day' ? 'Instant' : 'Advance'}</b> · Delivery: ${esc(o.delivery_date || 'Not scheduled')} · ${esc(a.recipient_name || 'Customer')} · ${esc(a.phone || '')}</div><p>${esc([a.address_line1, a.landmark, a.area, a.pincode].filter(Boolean).join(', '))}</p>${o.customer_note ? `<p class="muted small">Note: ${esc(o.customer_note)}</p>` : ''}${(items || []).filter((i) => i.order_id === o.id).map((i) => `<div class="sum-row"><span>${esc(i.product_name)} · ${esc(i.variant_name)} × ${i.quantity}${i.fulfilment_status === 'awaiting_procurement' ? ' <span class="badge badge-off">Awaiting stock</span>' : ''}</span></div>`).join('')}<div class="sum-row total"><span>${esc(String(o.payment_method).toUpperCase())} · ${fmt(rupees(o.total_paise))}</span><b>${esc(o.payment_status)}</b></div>${next.length ? `<div class="admin-form"><div class="form-field"><label for="zst-${o.id}">Next step</label><select id="zst-${o.id}">${next.map((s) => `<option value="${s}">${s.replaceAll('_', ' ')}</option>`).join('')}</select></div><div class="form-field"><label for="zrs-${o.id}">Reason (needed to cancel or mark delivered)</label><input id="zrs-${o.id}" maxlength="500"></div></div><button class="small-btn" type="button" onclick="zoneUpdateOrderStatus('${o.id}')">Save</button>` : ''}</div>`;
  }).join('') || '<div class="empty">No orders in this zone.</div>'}`;
}
async function zoneUpdateOrderStatus(id) {
  const status = $('zst-' + id).value, reason = $('zrs-' + id).value.trim();
  if ((status === 'cancelled' || status === 'delivered') && reason.length < 3) { notify('Give a reason first.'); return; }
  const { data, error } = await invokeOps('admin-ops', { action: 'order_status', order_id: id, status, reason });
  if (error || !data?.success) { notify(data?.error || 'Order update failed.'); return; }
  notify('Order updated.');
  await loadAdminTab('zoneorders');
}
async function adminZoneSlots() {
  const { data: rows, error } = await supabase.from('delivery_slots').select('id,label,starts_at,ends_at,max_orders,is_active').eq('zone_id', zoneAdminZone).order('starts_at');
  if (error) throw error;
  $('adminBody').innerHTML = `<h2>Delivery slots</h2>${zonePicker('zoneslots')}<div class="admin-card"><h3>Add a slot</h3><form class="admin-form" onsubmit="zoneAddSlot(event)"><div class="form-field"><label for="zsLabel">Name</label><input id="zsLabel" required maxlength="60" placeholder="Evening"></div><div class="form-field"><label for="zsStart">Starts</label><input id="zsStart" type="time" required></div><div class="form-field"><label for="zsEnd">Ends</label><input id="zsEnd" type="time" required></div><div class="form-field"><label for="zsMax">Most orders</label><input id="zsMax" type="number" min="1" max="500" value="20" required></div><div><button class="primary-btn">Add slot</button></div></form><p class="inline-note">Slots are switched off rather than deleted, so past orders keep their slot. Delivery fees and zone areas are set by a Super Admin.</p></div>${(rows || []).map((s) => `<div class="admin-card"><div class="section-head"><b>${esc(s.label)} · ${esc(String(s.starts_at).slice(0, 5))}–${esc(String(s.ends_at).slice(0, 5))}</b><span class="badge-status">${s.is_active ? 'On' : 'Off'}</span></div><div class="admin-form"><div class="form-field"><label for="zsm-${s.id}">Most orders</label><input id="zsm-${s.id}" type="number" min="1" max="500" value="${Number(s.max_orders) || ''}"></div></div><button class="small-btn" type="button" onclick="zoneSaveSlot('${s.id}')">Save</button> <button class="small-btn" type="button" onclick="zoneToggleSlot('${s.id}',${!s.is_active})">${s.is_active ? 'Switch off' : 'Switch on'}</button></div>`).join('') || '<div class="empty">No slots yet.</div>'}`;
}
async function zoneAddSlot(e) {
  e.preventDefault();
  const max = Number($('zsMax').value), start = $('zsStart').value, end = $('zsEnd').value;
  if (!Number.isInteger(max) || max < 1 || max > 500 || !start || !end || end <= start) { notify('Check the slot times and the number of orders.'); return; }
  const { error } = await supabase.from('delivery_slots').insert({ zone_id: zoneAdminZone, label: $('zsLabel').value.trim().slice(0, 60), starts_at: start, ends_at: end, max_orders: max, is_active: true });
  if (error) { notify('The slot could not be added.'); return; }
  notify('Slot added.'); await loadAdminTab('zoneslots');
}
async function zoneSaveSlot(id) {
  const max = Number($('zsm-' + id).value);
  if (!Number.isInteger(max) || max < 1 || max > 500) { notify('Enter 1 to 500 orders.'); return; }
  const { data, error } = await supabase.from('delivery_slots').update({ max_orders: max }).eq('id', id).eq('zone_id', zoneAdminZone).select('id');
  if (error || !data?.length) { notify('The slot could not be saved.'); return; }
  notify('Slot saved.'); await loadAdminTab('zoneslots');
}
async function zoneToggleSlot(id, on) {
  const { data, error } = await supabase.from('delivery_slots').update({ is_active: on }).eq('id', id).eq('zone_id', zoneAdminZone).select('id');
  if (error || !data?.length) { notify('The slot could not be changed.'); return; }
  await loadAdminTab('zoneslots');
}
async function adminZonePrices() {
  const [{ data: variants, error }, { data: reqs }] = await Promise.all([
    supabase.from('product_variants').select('id,name,price_paise,products(name)').eq('is_active', true).order('product_id').limit(500),
    supabase.from('zone_price_change_requests').select('id,variant_id,current_price_paise,proposed_price_paise,reason,status,decision_note,created_at').eq('zone_id', zoneAdminZone).order('created_at', { ascending: false }).limit(50)]);
  if (error) throw error;
  const vName = (id) => { const v = (variants || []).find((x) => x.id === id); return v ? `${v.products?.name || ''} · ${v.name}` : 'Size'; };
  $('adminBody').innerHTML = `<h2>Price requests</h2>${zonePicker('zoneprices')}<div class="admin-card"><h3>Ask for a price change</h3><form class="admin-form" onsubmit="zoneSubmitPrice(event)"><div class="form-field"><label for="zpVariant">Product size</label><select id="zpVariant" required><option value="">Choose</option>${(variants || []).map((v) => `<option value="${esc(v.id)}">${esc(v.products?.name || '')} · ${esc(v.name)} (now ${fmt(rupees(v.price_paise))})</option>`).join('')}</select></div><div class="form-field"><label for="zpPrice">New price (₹)</label><input id="zpPrice" inputmode="decimal" required></div><div class="form-field"><label for="zpReason">Reason</label><input id="zpReason" required minlength="3" maxlength="500" placeholder="Mandi rate changed"></div><div><button class="primary-btn">Send for approval</button></div></form><p class="inline-note">Prices are the same in every zone. A Super Admin approves or rejects each request; nothing changes until then.</p></div>${(reqs || []).map((r) => `<div class="admin-card"><div class="section-head"><b>${esc(vName(r.variant_id))}</b><span class="badge-status">${esc(r.status)}</span></div><div class="muted">${fmt(rupees(r.current_price_paise))} → ${fmt(rupees(r.proposed_price_paise))} · ${esc(r.reason)}${r.decision_note ? ` · Reply: ${esc(r.decision_note)}` : ''}</div></div>`).join('') || '<div class="empty">No requests yet.</div>'}`;
}
async function zoneSubmitPrice(e) {
  e.preventDefault();
  const paise = rupeesToPaise($('zpPrice').value), reason = $('zpReason').value.trim();
  if (!$('zpVariant').value || !paise) { notify('Choose a size and enter a valid price.'); return; }
  const { data, error } = await invokeOps('admin-ops', { action: 'submit_price_change', zone_id: zoneAdminZone, variant_id: $('zpVariant').value, new_price_paise: paise, reason });
  if (error || !data?.success) { notify(data?.error || 'The request could not be sent.'); return; }
  notify('Sent for approval.'); await loadAdminTab('zoneprices');
}
// Super Admin: assign or remove one Zone Admin per zone; approve or reject price requests.
async function adminZoneAdmins() {
  if (!roles.includes('admin')) { $('adminBody').innerHTML = '<h2>Zone Admins</h2><div class="empty">Only a Super Admin can manage Zone Admins and approve price changes.</div>'; return; }
  const [{ data: allZones, error }, list, { data: reqs }] = await Promise.all([
    supabase.from('delivery_zones').select('id,name,is_active').order('name'),
    invokeOps('admin-ops', { action: 'list_zone_admins' }),
    supabase.from('zone_price_change_requests').select('id,zone_id,variant_id,current_price_paise,proposed_price_paise,reason,status,created_at,product_variants(name,products(name))').order('created_at', { ascending: false }).limit(50)]);
  if (error) throw error;
  if (list.error || !list.data?.zone_admins) throw new Error(list.data?.error || 'Could not load Zone Admins.');
  const byZone = Object.fromEntries(list.data.zone_admins.map((z) => [z.zone_id, z]));
  const zn = (id) => ((allZones || []).find((z) => z.id === id) || {}).name || 'Zone';
  const pending = (reqs || []).filter((r) => r.status === 'pending'), done = (reqs || []).filter((r) => r.status !== 'pending').slice(0, 15);
  const reqRow = (r, act) => `<div class="admin-card"><div class="section-head"><b>${esc(r.product_variants?.products?.name || '')} · ${esc(r.product_variants?.name || '')}</b><span class="badge-status">${esc(r.status)}</span></div><div class="muted">${esc(zn(r.zone_id))} · ${fmt(rupees(r.current_price_paise))} → ${fmt(rupees(r.proposed_price_paise))} · ${esc(r.reason)}</div>${act ? `<button class="small-btn primary-btn" type="button" onclick="decidePriceChange('${r.id}',true)">Approve</button> <button class="small-btn" type="button" onclick="decidePriceChange('${r.id}',false)">Reject</button>` : ''}</div>`;
  $('adminBody').innerHTML = `<h2>Zone Admins</h2><p class="inline-note">Each zone can have one Zone Admin. They see and update only their zone's orders and slots and can ask for price changes. They cannot see payments, stock, settings, staff or other zones. Stock is shared by all zones.</p>${(allZones || []).map((z) => { const a = byZone[z.id]; return `<div class="admin-card"><div class="section-head"><b>${esc(z.name)}${z.is_active ? '' : ' (inactive)'}</b><span class="badge-status">${a ? 'Assigned' : 'No Zone Admin'}</span></div>${a ? `<div class="muted">${esc(a.name || 'Account')} · ${esc(a.email || '')}</div><button class="small-btn" type="button" onclick="removeZoneAdmin('${z.id}')">Remove</button>` : `<div class="admin-form"><div class="form-field"><label for="za-${z.id}">Email of an existing account</label><input id="za-${z.id}" type="email" placeholder="name@example.com"></div></div><button class="small-btn" type="button" onclick="assignZoneAdmin('${z.id}')">Assign</button>`}</div>`; }).join('')}<h2>Price requests waiting (${pending.length})</h2>${pending.map((r) => reqRow(r, true)).join('') || '<div class="empty">Nothing waiting.</div>'}${done.length ? `<h3>Recently decided</h3>${done.map((r) => reqRow(r, false)).join('')}` : ''}`;
}
async function assignZoneAdmin(zoneId) {
  const email = $('za-' + zoneId).value.trim();
  if (!email) { notify('Enter the email of an existing account.'); return; }
  if (!confirm(`Make ${email} the Zone Admin for this zone? They will see this zone's orders and customer delivery details.`)) return;
  const { data, error } = await invokeOps('admin-ops', { action: 'assign_zone_admin', zone_id: zoneId, email });
  if (error || !data?.success) { notify(data?.error || 'The Zone Admin could not be assigned.'); return; }
  notify('Zone Admin assigned.'); await loadAdminTab('zoneadmins');
}
async function removeZoneAdmin(zoneId) {
  const reason = prompt('Reason for removing this Zone Admin (optional):');
  if (reason === null) return;
  const { data, error } = await invokeOps('admin-ops', { action: 'remove_zone_admin', zone_id: zoneId, reason });
  if (error || !data?.success) { notify(data?.error || 'The Zone Admin could not be removed.'); return; }
  notify('Zone Admin removed.'); await loadAdminTab('zoneadmins');
}
async function decidePriceChange(id, approve) {
  if (approve && !confirm('Approve this price? It changes the price in every zone straight away.')) return;
  const note = approve ? null : prompt('Reason for rejecting (shown to the Zone Admin):');
  if (!approve && note === null) return;
  const { data, error } = await invokeOps('admin-ops', { action: 'decide_price_change', request_id: id, approve, note });
  if (error || !data?.success) { notify(data?.error || 'The decision could not be saved.'); return; }
  notify(approve ? 'Price approved.' : 'Request rejected.'); await loadAdminTab('zoneadmins');
}
Object.assign(ADMIN_EXTRA_TABS, { zoneorders: adminZoneOrders, zoneslots: adminZoneSlots, zoneprices: adminZonePrices, zoneadmins: adminZoneAdmins });
Object.assign(window, { openZoneAdmin, setZoneAdminZone, setZoneOrderFilter, zoneUpdateOrderStatus, zoneAddSlot, zoneSaveSlot, zoneToggleSlot, zoneSubmitPrice, assignZoneAdmin, removeZoneAdmin, decidePriceChange });

// ---- 4 Dec 2026: one delivery zone with several areas ----------------------------------------------------------------
// Areas are descriptive names inside the zone. They never decide who can order: serviceability still comes only from
// the existing GPS check (rules.js and create-order). No map boundary exists yet, and none is activated here.
function deliveryZoneCardHtml(zonesAll) {
  const active = zonesAll.filter((z) => z.is_active), inactive = zonesAll.filter((z) => !z.is_active);
  const superAdmin = roles.includes('admin');
  const combine = active.length > 1 ? `<div class="msg err">${active.length} zones are switched on: ${esc(active.map((z) => z.name).join(', '))}. Today all of these are areas of one zone.</div>${superAdmin ? `<div class="admin-form"><div class="form-field"><label for="zoneKeep">Zone to keep</label><select id="zoneKeep">${active.map((z) => `<option value="${z.id}">${esc(z.name)}</option>`).join('')}</select></div><div class="form-field"><label for="zoneKeepName">Zone name</label><input id="zoneKeepName" maxlength="80" placeholder="e.g. Lingampally zone"></div></div><button class="small-btn primary-btn" type="button" onclick="combineZones()">Combine into one zone</button><p class="inline-note">The kept zone gets every area name. The others are switched off, not deleted, so past orders keep their details. Fees must already be the same.</p>` : '<p class="inline-note">A Super Admin can combine them into one zone.</p>'}` : '';
  const zoneHtml = (z) => {
    const areas = (z.areas || []).filter(Boolean);
    return `<div class="zone-edit" data-zone="${z.id}"><div class="form-field"><label for="zn-${z.id}">Zone name</label><div class="zone-row"><input id="zn-${z.id}" value="${esc(z.name)}" maxlength="80"><button class="small-btn" type="button" onclick="saveZoneName('${z.id}')">Save name</button></div></div>
      <div class="form-field"><label>Areas in this zone (${areas.length})</label><div class="zone-chips">${areas.map((a, i) => `<span class="zone-chip">${esc(a)}<button type="button" aria-label="Remove ${esc(a)}" onclick="zoneRemoveArea('${z.id}',${i})">×</button></span>`).join('') || '<span class="muted">No areas yet.</span>'}</div><div class="zone-row"><input id="zna-${z.id}" maxlength="60" placeholder="Add an area, e.g. BHEL"><button class="small-btn" type="button" onclick="zoneAddArea('${z.id}')">Add area</button></div></div>
      <div class="muted small">Delivery fee ${fmt(rupees(z.delivery_fee_paise))}${z.free_delivery_min_paise != null ? ` · free on orders of ${fmt(rupees(z.free_delivery_min_paise))} or more` : ''} · minimum order ${fmt(rupees(z.minimum_order_paise))}</div>
      <div class="boundary-box"><b>Map boundary: not set up yet</b><p>Area names describe the zone; they do not make an address deliverable. Until you draw a boundary, orders are accepted only inside the existing GPS delivery limit (${TAAJA_RADIUS_M / 1000} km around the store), exactly as today.</p><button class="small-btn" type="button" disabled title="Coming later">Draw boundary on map (coming later)</button></div></div>`;
  };
  return `<div class="admin-card" id="zoneCard"><h3>Delivery zone</h3>${combine}${active.map(zoneHtml).join('') || '<div class="empty">No delivery zone is switched on.</div>'}${inactive.length ? `<details class="zone-off"><summary>Switched-off zones (${inactive.length})</summary>${inactive.map((z) => `<div class="cart-line"><div class="info"><div class="n">${esc(z.name)}</div><div class="p">${esc((z.areas || []).join(', '))} · fee ${fmt(rupees(z.delivery_fee_paise))}</div></div><button class="small-btn" type="button" onclick="toggleZone('${z.id}',true)">Activate</button></div>`).join('')}</details>` : ''}</div>`;
}
async function zoneAreasOf(id) {
  const { data, error } = await supabase.from('delivery_zones').select('areas').eq('id', id).single();
  if (error) { notify('The zone could not be loaded.'); return null; }
  return (data.areas || []).filter(Boolean);
}
async function saveZoneAreas(id, areas, okMsg) {
  const { data, error } = await supabase.from('delivery_zones').update({ areas, updated_at: new Date().toISOString() }).eq('id', id).select('id');
  if (error || !data?.length) { notify('The areas could not be saved.'); return; }
  await loadZones(); notify(okMsg); await loadAdminTab('settings');
}
async function zoneAddArea(id) {
  const name = ($('zna-' + id)?.value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 60) { notify('Enter an area name (2 to 60 characters).'); return; }
  const areas = await zoneAreasOf(id); if (!areas) return;
  if (areas.some((a) => a.toLowerCase() === name.toLowerCase())) { notify('That area is already in this zone.'); return; }
  await saveZoneAreas(id, [...areas, name], `${name} added to the zone.`);
}
async function zoneRemoveArea(id, index) {
  const areas = await zoneAreasOf(id); if (!areas || !areas[index]) return;
  if (areas.length === 1) { notify('Keep at least one area in the zone.'); return; }
  if (!confirm(`Remove ${areas[index]} from this zone's area list? This does not change who can order; the GPS check decides that.`)) return;
  const name = areas[index];
  await saveZoneAreas(id, areas.filter((_, i) => i !== index), `${name} removed.`);
}
async function saveZoneName(id) {
  const name = ($('zn-' + id)?.value || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) { notify('Enter a zone name (2 to 80 characters).'); return; }
  const { data, error } = await supabase.from('delivery_zones').update({ name, updated_at: new Date().toISOString() }).eq('id', id).select('id');
  if (error || !data?.length) { notify('The zone name could not be saved.'); return; }
  await loadZones(); notify('Zone name saved.'); await loadAdminTab('settings');
}
async function combineZones() {
  const keep = $('zoneKeep')?.value, name = ($('zoneKeepName')?.value || '').trim();
  if (!keep) return;
  if (!confirm('Combine all switched-on zones into the chosen one? The others are switched off (not deleted). Fees, orders and the GPS delivery check do not change.')) return;
  const { data, error } = await invokeOps('admin-ops', { action: 'merge_delivery_zones', zone_id: keep, name });
  if (error || !data?.success) { notify(data?.error || 'The zones could not be combined.'); return; }
  await loadZones(); notify(`Done: one zone with ${(data.result?.areas || []).length} areas.`); await loadAdminTab('settings');
}
Object.assign(window, { zoneAddArea, zoneRemoveArea, saveZoneName, combineZones });
