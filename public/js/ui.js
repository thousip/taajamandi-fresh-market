// TaajaMandi storefront — customer experience layer (Dec 2026 redesign). Loaded after admin-extra.js, before app.js.
// Presentation and navigation only: views (home, category page, profile page), toasts, skeletons, scroll reveal,
// dialog focus handling and order tracking. Every action calls the existing business functions in store.js/extras.js;
// no prices, rules or data writes are decided here (the profile edit uses the same profiles update as before).
'use strict';

// ------------------------------------------------------------------ views
let uiView = 'home';
const catState = { slug: null, q: '', sort: 'featured', inStock: false, sameDay: false };
function showView(view, { scroll = true } = {}) {
  uiView = view;
  for (const [id, v] of [['homeView', 'home'], ['categoryView', 'category'], ['profileView', 'profile']]) {
    const el = $(id); if (!el) continue;
    el.hidden = v !== view;
    if (v === view) { el.classList.remove('view-enter'); void el.offsetWidth; el.classList.add('view-enter'); }
  }
  document.body.dataset.view = view;
  document.querySelectorAll('#bottomNav [data-nav]').forEach((b) => {
    const on = (view === 'home' && b.dataset.nav === 'home') || (view === 'category' && b.dataset.nav === 'categories') || (view === 'profile' && b.dataset.nav === 'account');
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  if (view === 'category') renderCategoryView();
  if (scroll && typeof window.scrollTo === 'function') { try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch (e) { /* jsdom */ } }
}

// ------------------------------------------------------------------ category page
function renderCategoryView() {
  const box = $('categoryView'); if (!box || activeCat === 'all') return;
  if (catState.slug !== activeCat) Object.assign(catState, { slug: activeCat, q: '', sort: 'featured', inStock: false, sameDay: false });
  const soon = COMING_SOON.find((c) => c.slug === activeCat);
  const others = categories.filter((c) => c.slug !== activeCat && !COMING_SOON.some((s) => s.slug === c.slug) && categoryCount(c.slug));
  const otherNav = `<nav class="cat-switch" aria-label="Other categories"><button type="button" class="back-link" onclick="setCategory('all')">${ic('chev-l')}<span>All categories</span></button>${others.map((c) => `<button type="button" class="switch-chip" onclick="setCategory('${esc(c.slug)}')">${esc(c.name)}</button>`).join('')}</nav>`;
  if (soon) {
    box.innerHTML = `${otherNav}<div class="cat-hero soon-hero"><div class="cat-hero-text"><span class="eyebrow">Coming soon</span><h1>${esc(soon.name)}</h1><p>${esc(soon.note)} — we are setting up supply and delivery. It cannot be ordered yet.</p><button class="primary-btn inline" type="button" onclick="setCategory('all')">Browse vegetables and fruits</button></div><div class="cat-hero-media illus">${ic(soon.icon)}</div></div><div class="empty coming-soon"><b>${esc(soon.name)} is coming soon</b><p class="muted">We will announce it here when it is ready. It cannot be ordered yet.</p></div>`;
    return;
  }
  const all = filteredProducts(activeCat, '');
  const img = activeCat === 'fav' ? null : categoryImage(activeCat);
  const title = activeCat === 'fav' ? 'Saved items' : categoryTitle(activeCat);
  const rawDesc = categories.find((c) => c.slug === activeCat)?.description;
  const desc = rawDesc && rawDesc.trim().toLowerCase() !== title.trim().toLowerCase() && rawDesc.trim().toLowerCase() !== (categories.find((c) => c.slug === activeCat)?.name || '').trim().toLowerCase() ? rawDesc : null;
  const loading = !products.length;
  box.innerHTML = `${otherNav}<header class="cat-hero"><div class="cat-hero-text"><span class="eyebrow">${activeCat === 'fav' ? 'Your list' : 'Category'}</span><h1 id="catPageTitle">${esc(title)}</h1><p>${esc(desc || (activeCat === 'fav' ? 'Products you saved for later.' : 'Fresh stock, priced per size. Delivered across our Hyderabad areas.'))}</p><span class="cat-count" id="catCount">${loading ? 'Loading…' : `${all.length} product${all.length === 1 ? '' : 's'}`}</span></div>${img ? `<div class="cat-hero-media"><img src="${esc(img)}" alt="" width="480" height="480" fetchpriority="high"></div>` : `<div class="cat-hero-media illus">${ic(activeCat === 'fav' ? 'heart' : 'leaf')}</div>`}</header>
  <div class="cat-tools" role="search"><label class="cat-search"><span class="sr-only">Search in ${esc(title)}</span>${ic('search')}<input id="catSearch" type="search" placeholder="Search in ${esc(title)}" value="${esc(catState.q)}" autocomplete="off"></label>
   <label class="cat-sort"><span class="sr-only">Sort products</span>${ic('sliders')}<select id="catSort"><option value="featured">Featured</option><option value="price-asc">Price: low to high</option><option value="price-desc">Price: high to low</option><option value="name">Name A–Z</option></select></label>
   <div class="cat-filters" role="group" aria-label="Filters"><button type="button" class="filter-chip" id="fInStock" aria-pressed="${catState.inStock}">In stock</button><button type="button" class="filter-chip" id="fSameDay" aria-pressed="${catState.sameDay}">${ic('zap')}Instant today</button></div></div>
  <div class="grid" id="categoryGrid" aria-live="polite"></div>`;
  $('catSort').value = catState.sort;
  $('catSearch').addEventListener('input', (e) => { catState.q = e.target.value; renderCategoryGrid(); });
  $('catSort').addEventListener('change', (e) => { catState.sort = e.target.value; renderCategoryGrid(); });
  $('fInStock').addEventListener('click', () => { catState.inStock = !catState.inStock; $('fInStock').setAttribute('aria-pressed', String(catState.inStock)); renderCategoryGrid(); });
  $('fSameDay').addEventListener('click', () => { catState.sameDay = !catState.sameDay; $('fSameDay').setAttribute('aria-pressed', String(catState.sameDay)); renderCategoryGrid(); });
  renderCategoryGrid();
}
function renderCategoryGrid() {
  const grid = $('categoryGrid'); if (!grid) return;
  if (!products.length) { grid.innerHTML = skeletonCards(6); return; }
  const price = (p) => Number(defaultVariant(p.variants)?.price_paise ?? Infinity);
  let list = filteredProducts(activeCat, catState.q);
  if (catState.inStock) list = list.filter((p) => p.variants.some((v) => v.in_stock));
  if (catState.sameDay) list = list.filter((p) => deliveryModes(p).instant);
  if (catState.sort === 'price-asc') list = [...list].sort((a, b) => price(a) - price(b));
  if (catState.sort === 'price-desc') list = [...list].sort((a, b) => price(b) - price(a));
  if (catState.sort === 'name') list = [...list].sort((a, b) => a.name.localeCompare(b.name));
  const count = $('catCount'); if (count) count.textContent = `${list.length} product${list.length === 1 ? '' : 's'}`;
  grid.innerHTML = list.map(productCardHtml).join('') || `<div class="empty" style="grid-column:1/-1">${catState.q || catState.inStock || catState.sameDay ? 'Nothing matches these filters.' : activeCat === 'fav' ? 'You have not saved anything yet. Tap Save on a product to keep it here.' : activeCat === 'instant' ? 'Nothing is available for Instant delivery right now. You can still book Veggies, Fruits and Exotics for Advance delivery.' : 'No products in this category yet. Please check back soon.'}</div>`;
}
function skeletonCards(n) { return Array.from({ length: n }, () => '<div class="card skeleton" aria-hidden="true"><div class="card-media"></div><div class="card-body"><span class="sk-line w70"></span><span class="sk-line w40"></span><span class="sk-line w55"></span></div></div>').join(''); }

// ------------------------------------------------------------------ profile page
let profileEditing = false;
function showProfile({ push = true } = {}) {
  if (!session?.user) { openAuth(); return; }
  if (push && typeof history !== 'undefined' && history.pushState && location.pathname !== '/account') history.pushState({ view: 'profile' }, '', '/account' + location.search);
  document.title = 'My account · TaajaMandi';
  closeAuth();
  showView('profile');
  renderProfile();
}
async function renderProfile() {
  const box = $('profileView'); if (!box || !session?.user) return;
  const name = profile?.full_name || 'Customer', email = profile?.email || session.user.email || '', phone = profile?.phone || session.user.phone || '';
  const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || 'T';
  const m = typeof membership === 'undefined' ? null : membership;
  const member = m?.status === 'active' ? `<span class="member-pill">${ic('award')}${esc(m.plan_name || 'Member')}</span>` : '';
  const row = (icon, title, sub, action, extra = '') => `<button type="button" class="profile-row${extra}" onclick="${action}"><span class="pr-ic">${ic(icon)}</span><span class="pr-text"><b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</span>${ic('chev-r', 'pr-chev')}</button>`;
  const sa = typeof staffAccess === 'function' ? staffAccess() : {};
  const staffRows = (sa.admin ? row('sliders', 'Admin', 'Orders, products, stock, delivery and settings', 'openAdmin()') : '') + (sa.zone ? row('sliders', 'Zone admin', "Your zone's orders, slots and price requests", 'openAdmin()') : '') + (sa.delivery ? row('truck', 'My deliveries', 'Orders assigned to you', 'openDeliveries()') : '');
  box.innerHTML = `<header class="profile-head"><span class="avatar" aria-hidden="true">${esc(initials)}</span><div class="ph-text"><h1 id="profileName">${esc(name)}</h1><div class="ph-meta">${email ? `<span>${esc(email)}</span>` : ''}${phone ? `<span>${esc(phone)}</span>` : ''}</div>${member}</div><button type="button" class="ghost-btn ph-edit" onclick="toggleProfileEdit()">${ic('pencil')}<span>Edit profile</span></button></header>
  <div id="profileEdit" ${profileEditing ? '' : 'hidden'}></div>
  <div class="profile-grid">
   <section class="profile-card" aria-labelledby="pcOrders"><h2 id="pcOrders">Shopping</h2>${row('receipt', 'My orders', 'Track, reorder or get help with an order', 'openOrders()')}${row('scale', 'My bargains', 'Bulk price offers and counter-offers', 'openMyBargains()')}${row('heart', 'Saved items', `${typeof favourites === 'undefined' ? 0 : favourites.size} saved`, "setCategory('fav')")}</section>
   <section class="profile-card" aria-labelledby="pcAddr"><h2 id="pcAddr">Saved addresses</h2><div id="profileAddresses" class="addr-list"><div class="sk-line w70"></div><div class="sk-line w40"></div></div><p class="muted small">New addresses are saved when you check out with your GPS location.</p></section>
   <section class="profile-card" aria-labelledby="pcMember"><h2 id="pcMember">Membership</h2>${row('award', 'Membership', accountMembershipText() || 'Free deliveries every week or month', 'openMembership()')}</section>
   ${staffRows ? `<section class="profile-card staff-card" aria-labelledby="pcStaff"><h2 id="pcStaff">Staff tools</h2>${staffRows}</section>` : ''}
   <section class="profile-card" aria-labelledby="pcHelp"><h2 id="pcHelp">Help &amp; settings</h2>${row('chat', 'Customer support', 'Message us about an order or delivery', 'openSupport()')}${row('lock', 'Change password', email ? 'We email you a secure link' : 'Available for email accounts', 'sendPasswordChange()')}${row('logout', 'Sign out', '', 'signOut()', ' danger-row')}</section>
  </div>`;
  if (profileEditing) renderProfileEdit();
  loadProfileAddresses();
}
async function loadProfileAddresses() {
  const box = $('profileAddresses'); if (!box) return;
  const { data, error } = await supabase.from('addresses').select('*').eq('user_id', session.user.id).order('is_default', { ascending: false }).order('created_at', { ascending: false }).limit(10);
  if (!$('profileAddresses')) return;
  if (error) { box.innerHTML = '<p class="muted">Your addresses could not be loaded right now.</p>'; return; }
  box.innerHTML = (data || []).map((a) => `<div class="addr">${ic('pin')}<div><b>${esc(a.label || a.recipient_name || 'Address')}</b>${a.is_default ? '<span class="tag-default">Default</span>' : ''}<span>${esc([a.address_line1, a.address_line2, a.landmark && 'Near ' + a.landmark, a.area, a.city].filter(Boolean).join(', '))}</span></div></div>`).join('') || '<p class="muted">No saved addresses yet.</p>';
}
function toggleProfileEdit() { profileEditing = !profileEditing; const box = $('profileEdit'); if (!box) return; box.hidden = !profileEditing; if (profileEditing) { renderProfileEdit(); $('peName')?.focus(); } }
function renderProfileEdit() {
  const box = $('profileEdit'); if (!box) return;
  box.innerHTML = `<form class="profile-card edit-form" onsubmit="saveProfileEdit(event)"><h2>Edit profile</h2><div class="form-field"><label for="peName">Full name</label><input id="peName" autocomplete="name" required maxlength="120" value="${esc(profile?.full_name || '')}"></div><div class="form-field"><label for="pePhone">Mobile number</label><input id="pePhone" type="tel" inputmode="numeric" autocomplete="tel" maxlength="10" placeholder="10-digit mobile" value="${esc(String(profile?.phone || '').replace(/^\+?91/, ''))}"></div><div id="peMsg" aria-live="polite"></div><div class="form-actions"><button class="primary-btn inline" type="submit">Save changes</button><button class="ghost-btn" type="button" onclick="toggleProfileEdit()">Cancel</button></div></form>`;
}
async function saveProfileEdit(e) {
  e.preventDefault();
  const nameVal = $('peName').value.trim(), phoneVal = $('pePhone').value.replace(/\D/g, '');
  if (!nameVal) { showMsg('peMsg', 'Enter your name.'); return; }
  if (phoneVal && !/^[6-9]\d{9}$/.test(phoneVal)) { showMsg('peMsg', 'Enter a valid 10-digit Indian mobile number, or leave it blank.'); return; }
  const { error } = await supabase.from('profiles').update({ full_name: nameVal, phone: phoneVal || null, updated_at: new Date().toISOString() }).eq('id', session.user.id);
  if (error) { showMsg('peMsg', error.message || 'Could not save your profile.'); return; }
  await loadIdentity();
  profileEditing = false;
  renderProfile();
  showToast('Profile updated');
}
async function sendPasswordChange() {
  const email = profile?.email || session?.user?.email;
  if (!email) { notify('Password change is available for accounts that sign in with email.'); return; }
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: location.origin });
  notify(error ? error.message : `We sent a secure link to ${email}. Open it to choose a new password.`);
}

// ------------------------------------------------------------------ order tracking (My orders)
const ORDER_STEPS = [['pending', 'Placed'], ['confirmed', 'Confirmed'], ['packed', 'Packed'], ['out_for_delivery', 'On the way'], ['delivered', 'Delivered']];
function orderTrackHtml(status) {
  const s = String(status || '').replace(/ /g, '_');
  if (['cancelled', 'refunded'].includes(s)) return ''; // the status badge already says it
  const at = s === 'processing' ? 1 : ORDER_STEPS.findIndex(([k]) => k === s);
  return `<ol class="track" aria-label="Order progress">${ORDER_STEPS.map(([, label], i) => `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"${i === at ? ' aria-current="step"' : ''}><span class="dot">${i < at ? ic('check') : ''}</span><span class="lbl">${label}</span></li>`).join('')}</ol>`;
}
const uiBaseOpenOrders = openOrders;
openOrders = async function () {
  await uiBaseOpenOrders();
  document.querySelectorAll('#ordersBody > .admin-card').forEach((card) => {
    if (card.querySelector('.track') || card.dataset.tracked) return;
    card.dataset.tracked = '1';
    const badge = card.querySelector('.badge-status'); if (!badge) return;
    card.classList.add('order-card');
    badge.closest('.section-head')?.insertAdjacentHTML('afterend', orderTrackHtml(badge.textContent.trim()));
  });
};

// ------------------------------------------------------------------ feedback: toast, skeletons, reveal
let toastTimer = null;
function showToast(msg) {
  const host = $('toastHost'); if (!host) return;
  host.innerHTML = `<div class="toast">${ic('check')}<span>${esc(msg)}</span><button type="button" onclick="closeToast();openCart()">View basket</button></div>`;
  clearTimeout(toastTimer); toastTimer = setTimeout(closeToast, 3200);
}
function closeToast() { const host = $('toastHost'); if (host) host.innerHTML = ''; }
function uiSkeletons() {
  const grid = $('productGrid');
  if (grid && grid.getAttribute('aria-busy') === 'true' && !grid.querySelector('.skeleton')) grid.insertAdjacentHTML('afterbegin', skeletonCards(8));
  const cats = $('categories');
  if (cats && !cats.children.length) cats.innerHTML = Array.from({ length: 6 }, () => '<div class="cat-tile skeleton" aria-hidden="true"><span class="cat-media"></span><span class="sk-line w55"></span></div>').join('');
}
function uiReveal() {
  if (!('IntersectionObserver' in window) || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const io = new IntersectionObserver((entries) => entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -8% 0px' });
  document.querySelectorAll('#homeView > section:not(.promo-banners)').forEach((s) => { s.classList.add('reveal'); io.observe(s); });
}

// ------------------------------------------------------------------ dialogs: focus in, Escape closes, focus returns
const uiOpeners = new WeakMap();
function uiWatchDialogs() {
  if (!('MutationObserver' in window)) return;
  const dialogs = document.querySelectorAll('.overlay, .modal-overlay, .sheet-overlay');
  const mo = new MutationObserver((muts) => muts.forEach((m) => {
    const o = m.target, open = o.classList.contains('open');
    if (open && !o.dataset.uiOpen) {
      o.dataset.uiOpen = '1'; uiOpeners.set(o, document.activeElement);
      document.body.classList.add('no-scroll');
      setTimeout(() => { const f = o.querySelector('[role="dialog"] button, [role="dialog"] input, [role="dialog"] select, .drawer button, .modal button, .sheet button'); try { f?.focus({ preventScroll: true }); } catch (e) { /* ignore */ } }, 30);
    } else if (!open && o.dataset.uiOpen) {
      delete o.dataset.uiOpen;
      if (!document.querySelector('.overlay.open, .modal-overlay.open, .sheet-overlay.open')) document.body.classList.remove('no-scroll');
      const back = uiOpeners.get(o); try { if (back && document.contains(back)) back.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  }));
  dialogs.forEach((d) => mo.observe(d, { attributes: true, attributeFilter: ['class'] }));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const open = [...document.querySelectorAll('.overlay.open, .modal-overlay.open')].pop();
    if (!open || open.id === 'bargainOverlay') return;
    const close = { productDetailOverlay: closeProductDetails, authOverlay: closeAuth, weightOverlay: closeWeightPopup, cartOverlay: closeCart, checkoutOverlay: closeCheckout }[open.id];
    close ? close() : open.classList.remove('open');
  });
}

// ------------------------------------------------------------------ navigation wiring
function uiNav(target) {
  if (target === 'home') { setCategory('all'); return; }
  if (target === 'categories') { if (activeCat !== 'all') setCategory('all'); else showView('home', { scroll: false }); document.querySelector('.cat-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
  if (target === 'offers') { if (activeCat !== 'all' || uiView !== 'home') setCategory('all'); const d = $('dealsSection'); (d && !d.hidden ? d : $('catalogue'))?.scrollIntoView({ behavior: 'smooth', block: 'start' }); if (!d || d.hidden) showToast('No special offers today — here is everything fresh'); return; }
  if (target === 'membership') { openMembership(); return; }
  if (target === 'help') { openSupport(); return; }
  if (target === 'basket') { openCart(); return; }
  if (target === 'account') { session ? showProfile() : openAuth(); }
}
document.querySelectorAll('[data-nav]').forEach((b) => b.addEventListener('click', () => uiNav(b.dataset.nav)));
$('brandLink')?.addEventListener('click', (e) => { e.preventDefault(); uiNav('home'); });
$('searchInput')?.addEventListener('input', () => { if (uiView !== 'home' || activeCat !== 'all') { activeCat = 'all'; if (location.pathname !== '/') history.pushState?.({ cat: 'all' }, '', '/' + location.search); applyCategoryMeta(); showView('home', { scroll: false }); } });
$('searchInput')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('catalogue')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
// Compact sticky header after scrolling (phones); one passive listener, at most once per frame.
let uiScrollTick=false;
window.addEventListener('scroll',()=>{if(uiScrollTick)return;uiScrollTick=true;requestAnimationFrame(()=>{uiScrollTick=false;document.body.classList.toggle('scrolled',window.scrollY>120);});},{passive:true});
uiSkeletons();
uiWatchDialogs();
if (document.readyState === 'complete') uiReveal(); else window.addEventListener('load', uiReveal);

Object.assign(window, { showView, showProfile, renderCategoryView, renderProfile, toggleProfileEdit, saveProfileEdit, sendPasswordChange, showToast, closeToast, quickAdd, uiNav, setCategory, openOrders });

// ------------------------------------------------------------------ free gift added: branded modal (4 Dec 2026)
// Replaces the browser alert. Purely presentational: the gift is already saved by set_cart_free_offer, and online
// payment is still enforced by checkout and by the server.
let giftModalReturnFocus = null;
function showGiftModal() {
  closeGiftModal(true);
  giftModalReturnFocus = document.activeElement;
  const sparks = Array.from({ length: 8 }, (_, i) => `<i class="gm-spark gm-s${i + 1}"></i>`).join('');
  const el = document.createElement('div');
  el.className = 'gift-modal';
  el.id = 'giftModal';
  el.innerHTML = `<div class="gm-card" role="dialog" aria-modal="true" aria-labelledby="gmTitle" aria-describedby="gmText">
   <div class="gm-stage" aria-hidden="true">${sparks}
    <span class="gm-logo"><svg viewBox="0 0 24 24"><use href="#i-leaf"/></svg></span>
    <span class="gm-box"><span class="gm-lid"></span><span class="gm-body"></span><span class="gm-ribbon"></span></span>
   </div>
   <div class="gm-word">Taaja<span>Mandi</span></div>
   <h2 id="gmTitle">Your free gift has been added!</h2>
   <p id="gmText">Complete your order with online payment to receive your free gift.</p>
   <button type="button" class="primary-btn gm-ok" id="gmOk">Continue shopping</button>
  </div>`;
  el.addEventListener('click', (e) => { if (e.target === el) closeGiftModal(); });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); if (e.key === 'Escape') closeGiftModal(); else $('gmOk')?.focus(); } });
  document.body.appendChild(el);
  $('gmOk').addEventListener('click', () => closeGiftModal());
  requestAnimationFrame(() => { el.classList.add('open'); $('gmOk')?.focus(); });
}
function closeGiftModal(now = false) {
  const el = $('giftModal'); if (!el) return;
  el.removeAttribute('id');
  if (now) { el.remove(); return; }
  el.classList.remove('open'); el.classList.add('closing');
  setTimeout(() => el.remove(), 260);
  try { giftModalReturnFocus?.focus?.(); } catch (e) { /* element may be gone */ }
}
Object.assign(window, { showGiftModal, closeGiftModal, staffAccess });
