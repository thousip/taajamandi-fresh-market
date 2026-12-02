// TaajaMandi storefront — environment guard, Supabase client, catalogue, basket, auth, checkout and orders.
// Plain script (not a module): top-level names are shared with admin.js and app.js. Loaded after rules.js.
'use strict';

// Supabase project is chosen at build time (scripts/write-env-config.mjs): production builds only on production hosts; previews and local use QA.
const TAAJA_ENV = window.TAAJA_ENV;
if (!TAAJA_ENV || !TAAJA_ENV.supabaseUrl || !TAAJA_ENV.publishableKey
    || (TAAJA_ENV.environment === 'production' && !(TAAJA_ENV.allowedHosts || []).includes(location.hostname))) {
  document.body.innerHTML = '<main style="font-family:system-ui;padding:2rem;max-width:36rem;margin:auto"><h1>TaajaMandi is not available here</h1><p>This copy of the site has no valid environment configuration, so it will not connect to any database.</p></main>';
  throw new Error('TAAJA_ENV missing or not allowed on ' + location.hostname);
}
if (TAAJA_ENV.environment !== 'production') {
  const qaBanner = document.createElement('div');
  qaBanner.id = 'qaEnvBanner';
  qaBanner.setAttribute('role', 'status');
  qaBanner.textContent = 'QA / TEST ENVIRONMENT — not the live store. Orders here are test data (' + TAAJA_ENV.projectRef + ').';
  qaBanner.style.cssText = 'position:sticky;top:0;z-index:9999;background:#b91c1c;color:#fff;font:600 13px/1.4 system-ui;padding:6px 12px;text-align:center';
  document.body.prepend(qaBanner);
}
const productImageUrl = (client, path) => TAAJA_ENV.imagePublicBase
  ? TAAJA_ENV.imagePublicBase + String(path).split('/').map(encodeURIComponent).join('/')
  : client.storage.from('product-images').getPublicUrl(path).data.publicUrl;
const SUPABASE_URL = TAAJA_ENV.supabaseUrl;
const SUPABASE_PUBLISHABLE_KEY = TAAJA_ENV.publishableKey;
const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth:{ persistSession:true, autoRefreshToken:true, detectSessionInUrl:true } });
// Password recovery: the reset email link signs the user in with a recovery session. Remember it before
// the client clears the URL, then ask for a new password (Supabase does not prompt for one by itself).
const authUrlParams=new URLSearchParams((location.hash||'').replace(/^#/,'')+'&'+(location.search||'').replace(/^\?/,''));
let passwordRecoveryPending=authUrlParams.get('type')==='recovery';
supabase.auth.onAuthStateChange(event=>{if(event==='PASSWORD_RECOVERY'){passwordRecoveryPending=true;setTimeout(openPasswordRecovery,0);}});

let session=null, profile=null, roles=[], products=[], categories=[], zones=[], slots=[], cart={};
let zoneAdminZones=[]; // 3 Dec 2026: zones this account is Zone Admin of (RLS returns only its own rows)
let activeCat='all', searchTerm='', coupon=null, couponMsgText='', authMode='signin', authMethod='email', otpPendingPhone='', adminTab='overview', editingProduct=null, weightPopupState={pid:null,variantId:null};
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=n=>'₹'+(Number(n||0)).toLocaleString('en-IN',{maximumFractionDigits:2});
const rupees=paise=>Number(paise||0)/100;
const slugify=s=>String(s||'').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const iconFor=name=>esc(String(name||'').trim().charAt(0).toUpperCase()||'T'); // monogram for products without a photo (no emoji icons)
const showMsg=(id,msg,ok=false)=>{const el=$(id);if(el)el.innerHTML=`<div class="msg ${ok?'ok':'err'}">${esc(msg)}</div>`;};
const notify=msg=>alert(msg);
const ic=(name,cls='')=>`<svg class="ic ${cls}" aria-hidden="true" focusable="false"><use href="#i-${name}"/></svg>`;


function currentProduct(id){return products.find(p=>p.id===id);}
function currentVariant(id){for(const p of products){const v=p.variants.find(x=>x.id===id);if(v)return {...v,product:p};}return null;}
const MAX_LINE_QTY=50; // per basket line (packs); bulk buying goes through bargain requests
function cartCount(){return Object.values(cart).reduce((s,x)=>s+Number(x.qty||0),0);}
function cartSubtotal(){return Object.values(cart).reduce((s,x)=>s+rupees(x.variant.price_paise)*x.qty,0);}
function cartEntries(){return Object.entries(cart);}
// ---- Instant + Advance (1 Dec 2026). A basket line is one size in one delivery mode: key "<variant id>::<mode>".
// instant = delivered today (needs stock for tracked sizes); advance = booked for a later date (allowed at zero stock;
// the store procures it). Older lines have no mode ("<id>::") and must be given one before checkout. The mode of a line
// is only ever changed by the customer; the server checks every rule again at checkout.
function cartKey(variantId,mode){return String(variantId)+'::'+(mode||'');}
function keyParts(key){key=String(key);const i=key.indexOf('::');return i<0?{variantId:key,mode:null,bare:true}:{variantId:key.slice(0,i),mode:key.slice(i+2)||null,bare:false};}
const MODE_LABEL={instant:'Instant · today',advance:'Advance booking'};
function modeAllowed(v,mode){if(!v?.product)return false;const m=deliveryModes(v.product);if(mode==='instant')return m.instant&&!!v.in_stock&&instantOpenToday();if(mode==='advance')return m.nextDay&&v.available!==false;return false;}
function instantOpenToday(){try{return taajaBookingRules(taajaTodayIndia()).types.includes('same_day');}catch(e){return true;}}
function modesFor(v){return ['instant','advance'].filter(m=>modeAllowed(v,m));}
function orderable(v){return modesFor(v).length>0;}
function autoMode(v){const ms=modesFor(v);return ms.length===1?ms[0]:null;}
function modeReason(v,mode){const m=deliveryModes(v?.product);if(mode==='instant'){if(!m.instant)return 'Instant delivery is not offered for this product.';if(!instantOpenToday())return 'Instant delivery starts on 1 December.';if(v?.available!==false&&v?.track_stock&&!v.in_stock)return 'Instant delivery is unavailable: this size is out of stock today.'+(m.nextDay?' You can book it for Advance delivery.':'');return 'Instant delivery is unavailable for this size today.';}if(!m.nextDay)return 'Advance delivery is not offered for this product.';return 'This size is unavailable right now.';}
function linesForVariant(id){return cartEntries().filter(([k])=>keyParts(k).variantId===id);}
function qtyForVariant(id){return linesForVariant(id).reduce((s,[,x])=>s+Number(x.qty||0),0);}
function basketModes(){const m=new Set(cartEntries().map(([,x])=>x.mode||''));return {instant:m.has('instant'),advance:m.has('advance'),unchosen:m.has('')};}
function instantProducts(){return products.filter(p=>deliveryModes(p).instant&&p.variants.some(v=>v.in_stock));}
// ---- Basket safety (launch fix 21 Nov 2026) ----
// A quantity is valid only if it is a whole number from 1 to 50. Invalid values are NEVER converted to 50:
// a corrupted account line is quarantined (shown, excluded from the basket and checkout, removable), and an
// invalid guest entry is not restored. The guest basket carries a merge id, and the server applies each merge
// id at most once (merge_guest_cart), so several tabs or repeated sign-in events cannot add it twice.
const GUEST_CART_KEY='taajamandi_guest_cart_v1',GUEST_MERGE_KEY='taajamandi_guest_merge_id';
function validLineQty(q){q=Number(q);return Number.isInteger(q)&&q>=1&&q<=MAX_LINE_QTY?q:0;}
let cartQuarantine=[],cartLoadedFor=null,cartLoadChain=Promise.resolve();
function newGuestMergeId(){try{if(crypto?.randomUUID)return 'guest-'+crypto.randomUUID();}catch(e){}return 'guest-'+Date.now().toString(36)+Math.random().toString(36).slice(2,12);}
// Older guest baskets have no merge id: derive one from the stored text so every tab computes the same id.
function guestMergeIdFor(raw){try{const id=localStorage.getItem(GUEST_MERGE_KEY);if(id)return id;}catch(e){}let h=0x811c9dc5;for(let i=0;i<raw.length;i++){h^=raw.charCodeAt(i);h=Math.imul(h,0x01000193)>>>0;}return 'v1-'+h.toString(16).padStart(8,'0')+'-'+raw.length;}
function clearGuestCart(){try{localStorage.removeItem(GUEST_CART_KEY);localStorage.removeItem(GUEST_MERGE_KEY);}catch(e){}}
function saveGuestCart(){if(session?.user)return;try{const lines=Object.entries(cart).map(([id,x])=>[id,{qty:x.qty,mode:x.mode||null}]);if(!lines.length){clearGuestCart();return;}localStorage.setItem(GUEST_CART_KEY,JSON.stringify(Object.fromEntries(lines)));if(!localStorage.getItem(GUEST_MERGE_KEY))localStorage.setItem(GUEST_MERGE_KEY,newGuestMergeId());}catch(e){console.warn('Guest cart storage unavailable',e);}}
function readGuestCart(){let raw=null;try{raw=localStorage.getItem(GUEST_CART_KEY);}catch(e){}let parsed={};try{parsed=JSON.parse(raw||'{}')||{};}catch(e){parsed={};}const items=[],invalid=[];for(const [key,x] of Object.entries(parsed)){const kp=keyParts(key),mode=['instant','advance'].includes(x?.mode)?x.mode:(['instant','advance'].includes(kp.mode)?kp.mode:null),v=currentVariant(kp.variantId),q=validLineQty(x?.qty);if(v&&q)items.push({variant_id:kp.variantId,quantity:q,delivery_mode:mode});else invalid.push(key);}return {raw,items,invalid};}
function restoreGuestCart(){const g=readGuestCart();cart={};for(const it of g.items){const k=cartKey(it.variant_id,it.delivery_mode);cart[k]={variant:currentVariant(it.variant_id),qty:Math.min(MAX_LINE_QTY,(cart[k]?.qty||0)+it.quantity),mode:it.delivery_mode};}if(g.invalid.length){notify(`${g.invalid.length===1?'One item':g.invalid.length+' items'} saved on this device could not be restored because the quantity was not valid. Please add ${g.invalid.length===1?'it':'them'} again.`);saveGuestCart();}}

async function loadCatalogue(){
 // Performance (2 Dec 2026): everything the first screen needs is requested in ONE parallel wave. Sizes and photos no
 // longer wait for the product list (RLS already limits them to active products), and availability is read from the
 // size's own is_available flag instead of a separate Edge Function call (it returned the same rows; ~2 s cold start).
 const [cRes,pRes,vRes0,iRes0,sRes0,bRes0]=await Promise.all([
  supabase.from('categories').select('id,name,slug,description,image_url,sort_order').eq('is_active',true).order('sort_order'),
  supabase.from('products').select('*').eq('is_active',true).order('sort_order'),
  supabase.from('product_variants').select('id,product_id,name,sku,quantity,unit,price_paise,compare_at_price_paise,is_default,is_active,is_available,sort_order').eq('is_active',true).order('sort_order'),
  supabase.from('product_images').select('id,product_id,storage_path,alt_text,is_primary,sort_order').order('sort_order'),
  supabase.rpc('catalogue_stock').then(r=>r,()=>({data:null})),
  supabase.from('store_settings').select('key,value').eq('key','bargain_enabled').then(r=>r,()=>({data:null}))
 ]);
 if(cRes.error)console.warn('Categories:',cRes.error.message); if(pRes.error)console.warn('Products:',pRes.error.message);
 if(cRes.error&&pRes.error)throw new Error('Catalogue unavailable');
 categories=cRes.data||[]; const base=pRes.data||[]; const ids=base.map(p=>p.id),idSet=new Set(ids);
 let variants=[],images=[];
 if(ids.length){
  const vRes={...vRes0,data:(vRes0.data||[]).filter(v=>idSet.has(v.product_id))},iRes={...iRes0,data:(iRes0.data||[]).filter(i=>idSet.has(i.product_id))},sRes=sRes0,bRes=bRes0;
  const availability=new Map((vRes.data||[]).map(v=>[v.id,v.is_available!==false]));
  const stock=new Map((Array.isArray(sRes?.data)?sRes.data:[]).map(x=>[x.variant_id,x]));
  const bRow=(Array.isArray(bRes?.data)?bRes.data:[]).find(r=>r.key==='bargain_enabled');bargainGlobalOn=bRow?bRow.value?.value!==false:true;
  if(!vRes.error)variants=(vRes.data||[]).map(v=>{const st=stock.get(v.id),tracked=st?.track_stock===true,left=tracked?Number(st.available)||0:null;return {...v,available:availability.get(v.id)===true,in_stock:availability.get(v.id)===true&&!(tracked&&left<=0),track_stock:tracked,stock_left:left,low_stock:tracked&&st.low_stock===true};}); if(!iRes.error)images=iRes.data||[];
 }
 products=base.filter(p=>!COMING_SOON.some(c=>c.slug===(categories.find(x=>x.id===p.category_id)?.slug))).map(p=>{
  const cat=categories.find(c=>c.id===p.category_id);
  const vs=variants.filter(v=>v.product_id===p.id).sort((a,b)=>(b.is_default?1:0)-(a.is_default?1:0));
  const im=images.filter(i=>i.product_id===p.id).sort((a,b)=>(b.is_primary?1:0)-(a.is_primary?1:0))[0];
  const imageUrl=im?productImageUrl(supabase,im.storage_path):null;
  return {...p,catSlug:cat?.slug||'other',catName:cat?.name||'Other',variants:vs,imageUrl,icon:iconFor(p.name),price:defaultVariant(vs)?rupees(defaultVariant(vs).price_paise):null,mrp:defaultVariant(vs)?.compare_at_price_paise?rupees(defaultVariant(vs).compare_at_price_paise):null,unit:defaultVariant(vs)?.name||defaultVariant(vs)?.unit||''};
 });
 renderCategories();renderGrid();hideSplash();
}
// Start-up screen: removed when the catalogue is on screen (or on failure/timeout); never waits for optional requests.
function hideSplash(msg){const s=document.getElementById('appSplash');if(!s||s.classList.contains('done'))return;if(msg){const m=document.getElementById('appSplashMsg');if(m)m.textContent=msg;}s.classList.add('done');s.setAttribute('aria-hidden','true');setTimeout(()=>s.remove(),300);}
// Slow or failed start: stop the spinner and offer Try again / Continue (never an endless spinner).
function splashError(msg){const s=document.getElementById('appSplash');if(!s||s.classList.contains('done'))return false;s.classList.add('error');const m=document.getElementById('appSplashMsg');if(m)m.textContent=msg;const a=document.getElementById('appSplashActions');if(a)a.hidden=false;return true;}
// Category pages (Dec 2026 redesign): every category has its own page. Known categories keep short paths
// (/vegetables …); any other category uses /category/<slug>. Milk and Meat are "Coming soon" only.
const COMING_SOON=[{slug:'milk',name:'Milk',icon:'milk',note:'Fresh milk and dairy'},{slug:'meat',name:'Meat',icon:'meat',note:'Fresh chicken and mutton'}];
const CATEGORY_PAGES={'/instant':{slug:'instant',title:'Instant delivery · today'},'/vegetables':{slug:'veg',title:'Fresh vegetables'},'/fruits':{slug:'fruit',title:'Fresh fruits'},'/exotics':{slug:'exotic',title:'Exotic fruits & vegetables'},'/leafy-greens':{slug:'leafy',title:'Leafy greens'},'/herbs':{slug:'herb',title:'Herbs'},'/milk':{slug:'milk',title:'Milk — coming soon'},'/meat':{slug:'meat',title:'Meat — coming soon'},'/saved':{slug:'fav',title:'Saved items'}};
let bargainGlobalOn=true;
function categoryPath(slug){if(!slug||slug==='all')return '/';return Object.keys(CATEGORY_PAGES).find(k=>CATEGORY_PAGES[k].slug===slug)||('/category/'+encodeURIComponent(slug));}
function categoryTitle(slug){const page=CATEGORY_PAGES[categoryPath(slug)];if(page)return page.title;const c=categories.find(x=>x.slug===slug);return c?c.name:'Fresh produce';}
function applyCategoryMeta(){const page=activeCat&&activeCat!=='all',t=page?categoryTitle(activeCat)+' · TaajaMandi':'TaajaMandi — Fresh vegetables & fruits, Hyderabad';document.title=t;const d=document.querySelector('meta[name="description"]');if(d&&page)d.setAttribute('content',categoryTitle(activeCat)+' from TaajaMandi, delivered fresh in Hyderabad.');}
function categoryFromPath(path){const clean=String(path||'').replace(/\/+$/,'')||'/';if(CATEGORY_PAGES[clean])return CATEGORY_PAGES[clean].slug;const m=clean.match(/^\/category\/([a-z0-9-]+)$/i);return m?decodeURIComponent(m[1]):null;}
function setCategory(slug,{push=true}={}){activeCat=slug||'all';if(push&&typeof history!=='undefined'&&history.pushState){const path=categoryPath(activeCat);if(location.pathname!==path)history.pushState({cat:activeCat},'',path+location.search);}applyCategoryMeta();renderCategories();renderGrid();if(typeof showView==='function')showView(activeCat==='all'?'home':'category');}
function bargainOffered(p){return bargainGlobalOn&&p?.bargain_enabled!==false&&!!bargainRateVariant(p);}
function deliveryModes(p){return {instant:p?.instant_delivery_enabled!==false,nextDay:p?.next_day_delivery_enabled!==false};}
// Category tile photo: the category's own image if set, otherwise a real product photo from that category.
function categoryImage(slug){if(slug==='instant'){const l=instantProducts().filter(p=>p.imageUrl);return (l.find(p=>p.is_featured)||l[0])?.imageUrl||null;}const c=categories.find(x=>x.slug===slug);if(c?.image_url)return c.image_url;const list=products.filter(p=>p.catSlug===slug&&p.imageUrl);return (list.find(p=>p.is_featured)||list[0])?.imageUrl||null;}
function categoryCount(slug){if(slug==='instant')return instantProducts().length;return products.filter(p=>p.catSlug===slug).length;}
// 5 Dec 2026: the homepage shows exactly six primary categories, in this order, as a fixed grid (no swiping).
// Veggies, Fruits and Exotics are the real category records; Instant is every product that can go out today with
// stock; Milk and Meat are "Coming soon". Other categories with products stay reachable from the links below the grid.
const PRIMARY_CATEGORIES=[{slug:'instant',name:'Instant'},{slug:'veg',name:'Veggies'},{slug:'fruit',name:'Fruits'},{slug:'exotic',name:'Exotics'},{slug:'milk',name:'Milk'},{slug:'meat',name:'Meat'}];
function renderCategories(){
 const el=$('categories');if(!el)return;
 const tile=(slug,name,media,meta,extra='')=>`<button type="button" class="cat-tile${activeCat===slug?' active':''}${extra}" role="listitem" data-cat="${esc(slug)}" aria-pressed="${activeCat===slug}" aria-label="${esc(name)}"><span class="cat-media">${media}</span><span class="cat-name">${esc(name)}</span><span class="cat-meta">${meta}</span></button>`;
 const img=src=>`<img src="${esc(src)}" alt="" loading="lazy" decoding="async" width="160" height="160">`;
 const soon='<span class="soon-badge">Coming soon</span>';
 // Instant shows a product photo that no other tile uses (it would otherwise often repeat the Veggies photo).
 const usedImgs=new Set(['veg','fruit','exotic'].map(x=>categoryCount(x)?categoryImage(x):null).filter(Boolean));
 const instantImg=()=>{const l=instantProducts().filter(p=>p.imageUrl&&!usedImgs.has(p.imageUrl));return (l.find(p=>p.is_featured)||l[0])?.imageUrl||categoryImage('instant');};
 el.innerHTML=PRIMARY_CATEGORIES.map(pc=>{
  const cs=COMING_SOON.find(c=>c.slug===pc.slug);
  if(cs)return tile(pc.slug,pc.name,`<span class="cat-illus">${ic(cs.icon)}</span>`,soon,' cat-soon');
  const n=categoryCount(pc.slug),src=n?(pc.slug==='instant'?instantImg():categoryImage(pc.slug)):null;
  if(pc.slug==='instant')return tile('instant',pc.name,src?img(src):`<span class="cat-illus">${ic('zap')}</span>`,n?`${n} today`:'None today',' cat-instant'+(n?'':' cat-empty'));
  const c=categories.find(x=>x.slug===pc.slug);
  return tile(pc.slug,pc.name,src?img(src):`<span class="mono">${iconFor(c?.name||pc.name)}</span>`,n?`${n} items`:soon,n?'':' cat-soon');
 }).join('');
 const more=$('catMore');
 if(more){const extra=categories.filter(c=>!PRIMARY_CATEGORIES.some(pc=>pc.slug===c.slug)&&categoryCount(c.slug));more.hidden=!extra.length;more.innerHTML=extra.length?`<span>More:</span>${extra.map(c=>`<button type="button" class="switch-chip" data-cat="${esc(c.slug)}">${esc(c.name)}</button>`).join('')}`:'';}
}
function productCardHtml(p){
 const v=defaultVariant(p.variants),disc=v&&v.compare_at_price_paise>v.price_paise?Math.round((v.compare_at_price_paise-v.price_paise)/v.compare_at_price_paise*100):0;
 const media=p.imageUrl?`<img class="product-photo" src="${esc(p.imageUrl)}" alt="${esc(p.name)}" loading="lazy" decoding="async" width="320" height="240">`:`<span class="mono" aria-hidden="true">${p.icon}</span>`;
 const count=p.variants.reduce((s,x)=>s+qtyForVariant(x.id),0);
 // In the Instant category every card adds for Instant; elsewhere a card adds directly only when one mode is possible.
 const fm=activeCat==='instant'?'instant':null,full=x=>({...x,product:p});
 const available=p.variants.filter(x=>fm?modeAllowed(full(x),fm):orderable(full(x))),single=available.length===1&&p.variants.length===1?available[0]:null;
 const sMode=single?(fm||autoMode(full(single))):null,sLines=single?linesForVariant(single.id):[];
 const sKey=single?(sMode?cartKey(single.id,sMode):(sLines.length===1?sLines[0][0]:null)):null,sLine=sKey?cart[sKey]:null;
 let action;
 if(!p.variants.length)action='<div class="muted small">Ask us for availability</div>';
 else if(!available.length)action=`<button class="add-btn" type="button" disabled>${fm?'Not available today':'Out of stock'}</button>`;
 else if(single&&sLine?.qty)action=`<div class="stepper card-stepper" onclick="event.stopPropagation()"><button type="button" aria-label="Remove one ${esc(p.name)}" onclick="changeQty('${sKey}',-1)">${ic('minus')}</button><span aria-live="polite">${sLine.qty}</span><button type="button" aria-label="Add one more ${esc(p.name)}" onclick="changeQty('${sKey}',1)">${ic('plus')}</button></div>`;
 else if(single&&sMode)action=`<button class="add-btn" type="button" onclick="event.stopPropagation();quickAdd('${single.id}','${sMode}')">${ic('plus')}<span>Add</span></button>`;
 else if(single)action=`<button class="add-btn" type="button" onclick="event.stopPropagation();openProductDetails('${p.id}')">${ic('plus')}<span>Add</span></button>`;
 else action=`<button class="add-btn" type="button" onclick="event.stopPropagation();openProductDetails('${p.id}')">Choose size</button>`;
 return `<article class="card" data-pid="${esc(p.id)}" onclick="openProductDetails('${p.id}')"><div class="card-media">${dealTag(p)||(disc?`<span class="tag">${disc}% off</span>`:'')}${media}${bargainLabel(p)}</div><div class="card-body"><h3 class="name">${esc(p.name)}</h3>${p.telugu_name?`<div class="local">${esc(p.telugu_name)}</div>`:''}<div class="unit">${esc(v?.name||'Price not configured')}${p.variants.length>1?` · ${p.variants.length} sizes`:''}</div>${cardBadges(p)}<div class="card-foot"><div class="price-row"><span class="price">${v?fmt(rupees(v.price_paise)):'—'}</span>${v?.compare_at_price_paise?`<span class="mrp">${fmt(rupees(v.compare_at_price_paise))}</span>`:''}</div>${action}</div>${count&&!(single&&sLine)?`<div class="in-basket">${count} in basket</div>`:''}</div></article>`;
}
function filteredProducts(slug,term){const t=String(term||'').toLowerCase();const inst=slug==='instant'?new Set(instantProducts().map(p=>p.id)):null;return products.filter(p=>(slug==='all'||(inst&&inst.has(p.id))||p.catSlug===slug||(slug==='fav'&&typeof favourites!=='undefined'&&favourites.has(p.id)))&&(`${p.name} ${p.telugu_name||''}`).toLowerCase().includes(t));}
function renderGrid(){
 const grid=$('productGrid');grid.removeAttribute('aria-busy');
 const list=filteredProducts('all',searchTerm);
 $('resultCount').textContent=list.length+' item'+(list.length===1?'':'s');
 const title=$('catalogueTitle');if(title)title.textContent=searchTerm?`Results for “${searchTerm}”`:'All fresh produce';
 grid.innerHTML=list.map(productCardHtml).join('')||`<div class="empty" style="grid-column:1/-1">${products.length?'Nothing matches that search.':'No products have been added yet. Our store team is preparing the catalogue.'}</div>`;
 if(typeof renderCategoryView==='function'&&activeCat!=='all')renderCategoryView();
}
// Quick add from a card (single-size products only); multi-size products open the product page to choose a size.
async function quickAdd(variantId,mode){const v=currentVariant(variantId);if(!v)return;mode=mode||autoMode(v);if(!mode){openProductDetails(v.product.id);return;}const k=cartKey(variantId,mode);await changeQty(k,1);if(cart[k]&&typeof showToast==='function')showToast(`Added ${v.product.name} · ${v.name} · ${MODE_LABEL[mode]}`);}

// Card badges: delivery modes, stock (tracked sizes only) and bargain. Text only; the server decides at checkout.
function cardBadges(p){
 const m=deliveryModes(p),out=[];
 const full=x=>({...x,product:p}),anyIn=p.variants.some(x=>orderable(full(x)));
 let line='';
 if(anyIn){const parts=[],instNow=p.variants.some(x=>x.in_stock);if(m.instant&&instNow)parts.push('<span class="badge badge-instant" title="Delivered today">Instant</span>');else if(m.instant)parts.push('<span class="badge badge-off" title="Out of stock for today">Instant sold out</span>');if(m.nextDay)parts.push('<span class="badge badge-nextday" title="Book for a later date">Advance</span>');if(!m.instant&&!m.nextDay)parts.push('<span class="badge badge-off">Delivery paused</span>');line=`<div class="card-badges">${ic('truck','deliv-ic')}${parts.join('')}</div>`;}
 const tracked=p.variants.filter(x=>x.track_stock),low=tracked.find(x=>x.in_stock&&x.low_stock);
 if(low){const unit=low.unit==='piece'?(low.stock_left===1?'piece':'pieces'):low.unit==='pack'?(low.stock_left===1?'pack':'packs'):'left';out.push(`<span class="badge badge-low card-low">Only ${trimQty(low.stock_left)} ${unit==='left'?'left':unit+' left'}</span>`);}
 return line+out.join('');
}
// Bulk-price label sits on the product photo (only when bargaining is available for the product).
function bargainLabel(p){return bargainOffered(p)?`<span class="badge badge-bargain" title="Bulk price on 5 kg or more">${ic('scale')}Bulk price</span>`:'';}
function trimQty(n){return String(Math.round((Number(n)||0)*1000)/1000);}
// Edge Function call for admin/staff screens: on a refusal (HTTP 4xx/5xx) supabase-js returns no data, so the server's
// own reason (e.g. "Only pending orders can be confirmed") is read from the response body instead of a generic message.
async function invokeOps(fn,body){const r=await supabase.functions.invoke(fn,{body});if(r.error&&r.error.context&&typeof r.error.context.json==='function'){try{const d=await r.error.context.json();return {data:d,error:r.error};}catch(e){}}return r;}
async function getCartId(){
 if(!session?.user)return null;
 let {data,error}=await supabase.from('carts').select('id').eq('user_id',session.user.id).maybeSingle();
 if(error)throw error;
 if(data)return data.id;
 const created=await supabase.from('carts').insert({user_id:session.user.id}).select('id').single();
 if(created.error)throw created.error;return created.data.id;
}
async function persistCartVariant(variantId){
 if(!session?.user)return;
 const key=variantId,kp=keyParts(key),cartId=await getCartId(),line=cart[key];
 let q=supabase.from('cart_items').select('id').eq('cart_id',cartId).eq('variant_id',kp.variantId);
 q=kp.mode?q.eq('delivery_mode',kp.mode):q.is('delivery_mode',null);
 const {data:existing,error}=await q.maybeSingle();
 if(error)throw error;
 if(!line){if(existing){const r=await supabase.from('cart_items').delete().eq('id',existing.id);if(r.error)throw r.error;}return;}
 if(existing){const r=await supabase.from('cart_items').update({quantity:line.qty,updated_at:new Date().toISOString()}).eq('id',existing.id);if(r.error)throw r.error;}
 else{const r=await supabase.from('cart_items').insert({cart_id:cartId,variant_id:kp.variantId,quantity:line.qty,delivery_mode:kp.mode});if(r.error)throw r.error;}
}
// Loads run one at a time in each tab (boot, INITIAL_SESSION and SIGNED_IN can fire together).
function loadCustomerCart(mergeGuest=false){const run=cartLoadChain.then(()=>loadCustomerCartNow(mergeGuest));cartLoadChain=run.catch(()=>{});return run;}
async function loadCustomerCartNow(mergeGuest){
 if(!session?.user)return;
 const uid=session.user.id;let merged=false;
 if(mergeGuest){
  const g=readGuestCart();
  if(g.items.length){
   // The guest basket stays on this device until the server confirms the merge; nothing is lost on failure.
   const {data,error}=await supabase.rpc('merge_guest_cart',{p_merge_id:guestMergeIdFor(g.raw),p_items:g.items});
   if(error){console.warn('Guest basket merge failed',error);notify('We could not add the items you chose before signing in. They are kept on this device; we will try again when you reload.');}
   else{
    merged=true;
    try{if(localStorage.getItem(GUEST_CART_KEY)===g.raw)clearGuestCart();}catch(e){}
    if(data?.capped?.length)notify('Some sizes reached the limit of 50 per item, so they were set to 50. For larger quantities, send a bargain request.');
    if(data?.skipped?.some(s=>s.reason==='not_available'))notify('Some items you added before signing in are no longer sold and were not added.');
    if(data?.skipped?.some(s=>s.reason==='mode_not_available'))notify('Some items you added before signing in are no longer available for the delivery you chose, so they were not added. Please add them again.');
   }
  }else if(g.raw)clearGuestCart();
 }
 if(cartLoadedFor===uid&&!merged)return; // same account, nothing new: never re-read or rewrite on token refresh / tab focus
 const cartId=await getCartId();
 const {data:rows,error}=await supabase.from('cart_items').select('id,variant_id,quantity,delivery_mode').eq('cart_id',cartId);
 if(error)throw error;
 if(session?.user?.id!==uid)return; // signed out or switched account while loading
 cart={};cartQuarantine=[];
 for(const row of rows||[]){
  const v=currentVariant(row.variant_id),q=validLineQty(row.quantity);
  if(v&&q)cart[cartKey(row.variant_id,row.delivery_mode)]={variant:v,qty:q,mode:row.delivery_mode||null};
  else cartQuarantine.push({id:row.id,key:cartKey(row.variant_id,row.delivery_mode),variant_id:row.variant_id,quantity:Number(row.quantity),label:v?`${v.product.name} · ${v.name}`:'An item that is no longer sold',reason:v?'invalid_quantity':'not_sold'});
 }
 const firstLoad=cartLoadedFor!==uid;cartLoadedFor=uid;
 renderGrid();renderCartCount();renderCart();
 if(cartQuarantine.length&&firstLoad)notify('An item in your basket needs your attention: its saved quantity is not valid, so it was left out. Open your basket to remove it or choose a quantity.');
}
function resetCustomerCart(){cart={};cartQuarantine=[];cartLoadedFor=null;}
async function removeQuarantinedLine(rowId){
 const line=cartQuarantine.find(x=>x.id===rowId);if(!line||!session?.user)return;
 const {error}=await supabase.from('cart_items').delete().eq('id',rowId);
 if(error){notify('Could not remove that item. Please try again.');return;}
 cartQuarantine=cartQuarantine.filter(x=>x.id!==rowId);renderCart();renderGrid();
}
async function changeQty(key,delta){
 const kp=keyParts(key),v=currentVariant(kp.variantId);if(!v)return;
 let mode=kp.mode;
 if(kp.bare){mode=autoMode(v);if(!mode&&delta>0){if(orderable(v))openProductDetails(v.product.id);else notify('This size is currently unavailable.');return;}}
 const k=cartKey(kp.variantId,mode);
 if(delta>0&&mode&&!modeAllowed(v,mode)){notify(modeReason(v,mode));return;}
 if(delta>0&&!mode&&!orderable(v)){notify('This size is currently unavailable.');return;}
 const quarantined=cartQuarantine.some(x=>(x.key||cartKey(x.variant_id,null))===k);
 if(quarantined&&delta<=0)return; // a quarantined line is resolved only by an explicit new quantity or removal
 const before=cart[k]?{...cart[k]}:null;
 const qty=(cart[k]?.qty||0)+delta;
 if(delta>0&&qty>MAX_LINE_QTY){notify(`You can add up to ${MAX_LINE_QTY} of one size. For bulk quantities, send a bargain request.`);return;}
 if(qty<=0)delete cart[k];else cart[k]={variant:v,qty,mode};
 renderGrid();renderCartCount();renderCart();saveGuestCart();
 try{await persistCartVariant(k);if(quarantined){cartQuarantine=cartQuarantine.filter(x=>(x.key||cartKey(x.variant_id,null))!==k);renderCart();}}
 catch(e){console.error(e);const m=String(e?.message||'');if(/Instant|Advance/.test(m)){if(before)cart[k]=before;else delete cart[k];renderGrid();renderCartCount();renderCart();notify(m);}else notify('Could not sync your basket. Please check your connection and try again.');}
}
// The customer moves a line to another delivery mode (never done automatically). Quantities of the same size and mode merge.
async function setLineMode(key,mode){
 const kp=keyParts(key),line=cart[key],v=currentVariant(kp.variantId);if(!line||!v||kp.mode===mode)return;
 if(!modeAllowed(v,mode)){notify(modeReason(v,mode));return;}
 const k=cartKey(kp.variantId,mode),qty=Math.min(MAX_LINE_QTY,(cart[k]?.qty||0)+line.qty);
 if((cart[k]?.qty||0)+line.qty>MAX_LINE_QTY)notify(`You can add up to ${MAX_LINE_QTY} of one size, so this line was set to ${MAX_LINE_QTY}.`);
 delete cart[key];cart[k]={variant:v,qty,mode};
 renderGrid();renderCartCount();renderCart();saveGuestCart();
 try{await persistCartVariant(key);await persistCartVariant(k);}catch(e){console.error(e);notify(String(e?.message||'').match(/Instant|Advance/)?e.message:'Could not sync your basket. Please check your connection and try again.');cartLoadedFor=null;try{await loadCustomerCart(false);}catch(_){}}
}
function renderCartCount(){const n=cartCount();$('cartCount').textContent=n;const b=document.getElementById('bnCount');if(b){b.textContent=n;b.hidden=!n;}const c=$('cartBtn');if(c){c.classList.remove('bump');if(n){void c.offsetWidth;c.classList.add('bump');}}}
function quarantineHtml(){
 if(!cartQuarantine.length)return '';
 return `<div class="cart-quarantine msg err" role="alert"><b>Needs your attention</b><p>${cartQuarantine.length===1?'This item has':'These items have'} a saved quantity that is not valid, so ${cartQuarantine.length===1?'it is':'they are'} not in your basket and will not be ordered.</p>${cartQuarantine.map(q=>`<div class="sum-row"><span>${esc(q.label)} · saved quantity ${esc(Number(q.quantity).toLocaleString('en-IN'))}</span><span><button class="small-btn" type="button" data-row="${esc(q.id)}" onclick="removeQuarantinedLine('${esc(q.id)}')">Remove</button>${q.reason==='invalid_quantity'?` <button class="small-btn" type="button" onclick="changeQty('${esc(q.key)}',1)">Keep 1</button>`:''}</span></div>`).join('')}</div>`;
}
// Phase 1D: sizes the store marked unavailable stay in the basket, flagged, and block checkout until removed.
// Basket checks use the current catalogue (stock and switches may change after a line was added).
function liveVariant(c){return currentVariant(c.variant?.id)||c.variant;}
function unavailableCartLines(){return cartEntries().filter(([,c])=>c.mode?!modeAllowed(liveVariant(c),c.mode):!orderable(liveVariant(c)));}
// Older lines without a mode can still check out together (the delivery type is chosen at checkout, as before), but not
// mixed with lines that have a mode.
function unchosenCartLines(){const bm=basketModes();if(!(bm.instant||bm.advance))return [];return cartEntries().filter(([,c])=>!c.mode&&orderable(liveVariant(c)));}
function cartLineHtml(id,c){c={...c,variant:liveVariant(c)};const p=c.variant.product;const image=p.imageUrl?`<img class="line-photo" src="${esc(p.imageUrl)}" alt="" width="56" height="56">`:`<span class="line-photo mono" aria-hidden="true">${p.icon}</span>`;
 const ok=c.mode?modeAllowed(c.variant,c.mode):false,other=c.mode==='instant'?'advance':'instant';
 let note='';
 if(!c.mode&&orderable(c.variant))note=`<div class="mode-choose" role="group" aria-label="Choose delivery for ${esc(p.name)}"><span>Choose delivery:</span>${modesFor(c.variant).map(m=>`<button type="button" class="small-btn" onclick="setLineMode('${id}','${m}')">${MODE_LABEL[m]}</button>`).join('')}</div>`;
 else if(c.mode&&!ok)note=`<div class="msg err" role="status">${esc(modeReason(c.variant,c.mode))}${modeAllowed(c.variant,other)?` <button type="button" class="small-btn" onclick="setLineMode('${id}','${other}')">Move to ${MODE_LABEL[other]}</button>`:' Remove it to continue.'}</div>`;
 else if(!c.mode)note='<div class="msg err" role="status">Unavailable today. Remove it to continue.</div>';
 const waiting=c.mode==='advance'&&c.variant.track_stock&&!c.variant.in_stock?'<div class="inline-note">Booked for procurement: we will source it for your date.</div>':'';
 return `<div class="cart-line" data-mode="${esc(c.mode||'')}">${image}<div class="info"><div class="n">${esc(p.name)}</div><div class="p">${esc(c.variant.name)} · ${c.qty} × ${fmt(rupees(c.variant.price_paise))}</div>${c.mode?lineModeSwitchHtml(id,c):''}${cartLineNote(id)}${note}${waiting}</div><div class="stepper line-stepper"><button type="button" aria-label="Remove one ${esc(p.name)}" onclick="changeQty('${id}',-1)">${ic('minus')}</button><span aria-live="polite">${c.qty}</span><button type="button" aria-label="Add one more ${esc(p.name)}" onclick="changeQty('${id}',1)">${ic('plus')}</button></div></div>`;}
const LINE_MODE_SHORT={instant:'Instant',advance:'Advance'};
function lineModeSwitchHtml(id,c){const p=c.variant.product;return `<div class="line-modes" role="radiogroup" aria-label="Delivery for ${esc(p.name)} ${esc(c.variant.name)}">${['instant','advance'].map(m=>{const on=c.mode===m,ok=modeAllowed(c.variant,m);return `<button type="button" class="line-mode${on?' on':''}" role="radio" aria-checked="${on}" data-mode="${m}" ${!on&&!ok?`disabled title="${esc(modeReason(c.variant,m))}"`:''} ${on?'':`onclick="setLineMode('${id}','${m}')"`}>${LINE_MODE_SHORT[m]}</button>`;}).join('')}</div>`;}
function advanceGroupSub(){try{const r=taajaBookingRules(taajaTodayIndia());const d=r.minAdvance?taajaFormatDate(r.minAdvance).replace(/, \d{4}$/,''):'';return d?`From ${d} · pick the date at checkout`:'Choose a date at checkout';}catch(e){return 'Choose a date at checkout';}}
function cartSectionsHtml(){const e=cartEntries(),sec=(mode,title,sub)=>{const l=e.filter(([,c])=>(c.mode||'')===mode);if(!l.length)return '';const st=l.reduce((s,[,c])=>s+c.variant.price_paise*c.qty,0);return `<section class="cart-group" data-group="${mode||'choose'}"><div class="cart-group-head"><b>${title}</b><span>${sub}</span><span class="cart-group-sub">${fmt(rupees(st))}</span></div>${l.map(([id,c])=>cartLineHtml(id,c)).join('')}</section>`;};
 return sec('instant','Instant delivery','Today · 2–3 hours')+sec('advance','Advance booking',advanceGroupSub())+sec('','Choose delivery',basketModes().instant||basketModes().advance?'Pick Instant or Advance for each item':'Pick per item, or choose at checkout');}
function renderCart(){
 const items=$('cartItems'),entries=cartEntries();
 if(!entries.length){items.innerHTML=quarantineHtml()+`<div class="empty basket-empty">${ic('bag','empty-ic')}<b>Your basket is empty</b><span>Add something fresh from the mandi.</span><button type="button" class="ghost-btn" onclick="closeCart();showView('home')">Start shopping</button></div>`;$('cartFoot').innerHTML='';return;}
 items.innerHTML=quarantineHtml()+cartSectionsHtml();
 const blocked=unavailableCartLines().length||unchosenCartLines().length||cartQuarantine.length;
 const pr=cartPricing(null),sub=rupees(pr.payable);$('cartFoot').innerHTML=`${freeOfferSectionHtml()}${cartSummaryRows(pr)}<div class="sum-row"><span>Subtotal</span><span>${fmt(sub)}</span></div>${basketDeliveryRows(pr)}${basketModes().instant&&basketModes().advance?'<div class="inline-note">Instant and Advance items are delivered separately, paid together, with one delivery fee.</div>':''}${unavailableCartLines().length?(unavailableCartLines().some(([,c])=>!orderable(liveVariant(c)))?'<div class="msg err" role="alert">Some sizes in your basket are unavailable today. Remove them to continue.</div>':'<div class="msg err" role="alert">Some items cannot be delivered the way you chose. Move or remove them to continue.</div>'):''}${unchosenCartLines().length?'<div class="msg err" role="alert">Choose Instant or Advance delivery for every item to continue.</div>':''}<button class="primary-btn" onclick="openCheckout()" ${blocked?'disabled':''}>Proceed to checkout</button>`;
}
// Basket delivery (21 Nov 2026): every active area uses the same rule today (₹30, free from ₹249), so the basket shows
// the real fee, the amount still needed for free delivery and the total. The server applies the same rule at checkout.
// If areas ever have different rules, the basket says the fee depends on the area instead of guessing.
function basketDeliveryRule(){const act=(zones||[]).filter(z=>z.is_active!==false);if(!act.length)return null;const k=z=>`${Number(z.delivery_fee_paise||0)}|${z.free_delivery_min_paise==null?'':Number(z.free_delivery_min_paise)}`;return act.every(z=>k(z)===k(act[0]))?act[0]:null;}
function basketDeliveryRows(pr){const z=basketDeliveryRule();if(!z){const subOnly=rupees(pr.payable);return `<div class="sum-row"><span>Delivery</span><span>Depends on your area</span></div><div class="inline-note">The delivery fee for your area is shown at checkout.</div><div class="sum-row total"><span>Subtotal</span><span>${fmt(subOnly)}</span></div>`;}const p=cartPricing(z);const min=z.free_delivery_min_paise==null?null:Number(z.free_delivery_min_paise);const feeText=p.fee>0?fmt(rupees(p.fee)):'FREE';let note='';if(p.feeWaived)note='Free delivery with your membership.';else if(p.fee>0&&min!=null&&p.payable<min)note=`Add ${fmt(rupees(min-p.payable))} more for FREE delivery (free on orders of ${fmt(rupees(min))} or more).`;else if(p.fee===0&&min!=null)note='You get FREE delivery on this order.';return `<div class="sum-row"><span>Delivery</span><span>${feeText}</span></div>${note?`<div class="inline-note">${note}</div>`:''}<div class="sum-row total"><span>Total</span><span>${fmt(rupees(p.total))}</span></div>`;}
function openCart(){$('cartOverlay').classList.add('open');renderCart();}
function closeCart(){$('cartOverlay').classList.remove('open');}
function openWeightPopup(pid){const p=currentProduct(pid);if(!p||!p.variants.length)return;weightPopupState={pid,variantId:p.variants.find(v=>v.is_default)?.id||p.variants[0].id};renderWeightPopup();$('weightOverlay').classList.add('open');}
function renderWeightPopup(){const p=currentProduct(weightPopupState.pid);if(!p)return;const selected=p.variants.find(v=>v.id===weightPopupState.variantId);$('weightBody').innerHTML=`<div class="modal-head"><div class="icon">${p.icon}</div><div class="ttl"><div class="n">${esc(p.name)}</div><div class="u">Choose size / weight</div></div><button class="icon-btn" aria-label="Close" onclick="closeWeightPopup()">${ic('x')}</button></div><div class="weight-list">${p.variants.map(v=>`<div class="weight-opt ${v.id===weightPopupState.variantId?'sel':''}" ${v.in_stock?`onclick="selectVariant('${v.id}')"`:'style="opacity:.45;cursor:not-allowed"'}><span class="w">${esc(v.name)} ${v.in_stock?'':'· Out of stock'}</span><span class="pr">${fmt(rupees(v.price_paise))}</span></div>`).join('')}</div><button class="primary-btn" onclick="confirmWeightAdd()" ${selected?.in_stock?'':'disabled'}>Add to basket · ${fmt(rupees(selected?.price_paise||0))}</button>`;}
function selectVariant(id){if(!currentVariant(id)?.in_stock){notify('This size is out of stock.');return;}weightPopupState.variantId=id;renderWeightPopup();}
async function confirmWeightAdd(){if(!currentVariant(weightPopupState.variantId)?.in_stock)return;await changeQty(weightPopupState.variantId,1);closeWeightPopup();}
function closeWeightPopup(){$('weightOverlay').classList.remove('open');}

let detailState={pid:null,variantId:null,packs:1,mode:null};
function detailDefaultMode(v){if(!v)return null;if(activeCat==='instant'&&modeAllowed(v,'instant'))return 'instant';return autoMode(v);}
function openProductDetails(pid){const p=currentProduct(pid);if(!p)return;const first=p.variants.find(x=>orderable({...x,product:p}))||defaultVariant(p.variants);detailState={pid,variantId:first?.id||null,packs:1,mode:null};detailState.mode=detailDefaultMode(first?currentVariant(first.id):null);renderProductDetails();$('productDetailOverlay').classList.add('open');}
function modeSelectorHtml(v){if(!v)return '';const opt=(m,title,sub)=>{const ok=modeAllowed(v,m),on=detailState.mode===m;return `<button type="button" class="mode-opt ${on?'sel':''}" role="radio" aria-checked="${on}" data-mode="${m}" ${ok?`onclick="selectDetailMode('${m}')"`:'disabled'}><span class="w">${ic(m==='instant'?'zap':'calendar')}${title}</span><span class="muted small">${ok?sub:esc(modeReason(v,m))}</span></button>`;};return `<b class="panel-title">Delivery</b><div class="mode-list" role="radiogroup" aria-label="Delivery">${opt('instant','Instant','Delivered today')}${opt('advance','Advance','Book for a later date')}</div>${modesFor(v).length>1&&!detailState.mode?'<div class="inline-note">Choose Instant or Advance delivery.</div>':''}`;}
function selectDetailMode(m){const v=currentVariant(detailState.variantId);if(!v||!modeAllowed(v,m))return;detailState.mode=m;renderProductDetails();}
function renderProductDetails(){
 const p=currentProduct(detailState.pid);if(!p)return;
 const list=sortVariantsForDisplay(p.variants),sel=list.find(v=>v.id===detailState.variantId)||null,packs=detailState.packs,kg=sel?variantKg(sel):null,rate=sel?perKgPaise(sel):null;
 const media=p.imageUrl?`<img class="product-detail-photo" src="${esc(p.imageUrl)}" alt="${esc(p.name)}" decoding="async" width="720" height="450">`:`<span class="mono mono-lg" aria-hidden="true">${p.icon}</span>`;
 const options=list.map(v=>{const on=v.id===detailState.variantId,can=orderable({...v,product:p});return `<button type="button" class="weight-opt ${on?'sel':''}" role="radio" aria-checked="${on}" data-variant-id="${esc(v.id)}" ${can?`onclick="selectDetailVariant('${v.id}')"`:'disabled'}><span class="w">${esc(v.name)}${can?(v.in_stock?'':' · Advance only'):' · Out of stock'}</span><span class="pr">${fmt(rupees(v.price_paise))}${v.compare_at_price_paise>v.price_paise?` <s class="mrp">${fmt(rupees(v.compare_at_price_paise))}</s>`:''}</span></button>`;}).join('');
 const selFull=sel?currentVariant(sel.id):null,dMode=detailState.mode,inBasket=sel&&dMode?cart[cartKey(sel.id,dMode)]?.qty||0:0;
 const buy=sel&&orderable(selFull)?`${modeSelectorHtml(selFull)}<div class="qty-row"><span>Quantity</span><div class="stepper detail-stepper"><button type="button" aria-label="Decrease quantity" onclick="changeDetailPacks(-1)" ${packs<=1?'disabled':''}>${ic('minus')}</button><span id="detailPacks" aria-live="polite">${packs}</span><button type="button" aria-label="Increase quantity" onclick="changeDetailPacks(1)" ${packs>=MAX_PACKS?'disabled':''}>${ic('plus')}</button></div></div><div class="sum-row total"><span>${packs} × ${esc(sel.name)}${kg&&packs>1?` = ${formatKg(kg*packs)}`:''}</span><b id="detailTotal">${fmt(rupees(sel.price_paise*packs))}</b></div>${inBasket?`<div class="muted small">${inBasket} × ${esc(sel.name)} already in your basket for ${MODE_LABEL[dMode]}</div>`:''}<button class="primary-btn" id="detailAddBtn" onclick="addDetailToBasket()" ${dMode&&modeAllowed(selFull,dMode)?'':'disabled'}>${ic('bag')}${dMode?`Add for ${MODE_LABEL[dMode]} · ${fmt(rupees(sel.price_paise*packs))}`:'Choose Instant or Advance'}</button>`:'<div class="muted">This size is currently unavailable. Please check again later.</div>';
 const m=deliveryModes(p),info=[m.instant?`<li>${ic('zap')}Instant delivery today when in stock</li>`:'',m.nextDay?`<li>${ic('calendar')}Advance booking for a later date</li>`:'',rate?`<li>${ic('scale')}${fmt(rupees(rate))} per kg</li>`:''].join('');
 const bargain=bargainOffered(p)?`<div class="detail-panel bulk-panel"><div><b>Buying ${BARGAIN_MIN_KG} kg or more?</b><p class="muted">Send us a bulk price offer. We reply with our best price.</p></div><button class="bargain-btn" id="openBargainBtn" onclick="openBargain('${p.id}')">Bargain for a better price</button></div>`:'';
 $('productDetailBody').innerHTML=`<button class="icon-btn pd-close" aria-label="Close" onclick="closeProductDetails()">${ic('x')}</button><div class="pd"><div class="pd-media">${media}</div><div class="pd-info"><div class="pd-eyebrow">${esc(p.catName||'Fresh produce')}</div><h2 class="pd-name" id="pdName">${esc(p.name)}</h2>${p.telugu_name?`<div class="pd-local">${esc(p.telugu_name)}</div>`:''}<div class="detail-price" id="detailPrice">${sel?`${fmt(rupees(sel.price_paise))} <span class="muted">· ${esc(sel.name)}${rate&&kg!==1?` · ${fmt(rupees(rate))}/kg`:''}</span>`:'Price on request'}</div><div class="detail-panel"><b class="panel-title">Choose size</b><div class="weight-list" role="radiogroup" aria-label="Size">${options||'<div class="muted">No sizes are configured for this product.</div>'}</div>${buy}</div><div class="pd-about"><h3>About this product</h3><p>${esc(p.description||'Fresh quality selected for your home.')}</p>${info?`<ul class="pd-facts">${info}</ul>`:''}</div>${bargain}</div></div>`;
}
function selectDetailVariant(id){const v=currentVariant(id);if(!v||v.product.id!==detailState.pid)return;if(!orderable(v)){notify('This size is out of stock.');return;}detailState.variantId=id;detailState.packs=1;if(!detailState.mode||!modeAllowed(v,detailState.mode))detailState.mode=detailDefaultMode(v);renderProductDetails();}
function changeDetailPacks(delta){detailState.packs=Math.min(MAX_PACKS,Math.max(1,detailState.packs+delta));renderProductDetails();}
async function addDetailToBasket(){const v=currentVariant(detailState.variantId),mode=detailState.mode;if(!v||v.product.id!==detailState.pid||!mode||!modeAllowed(v,mode))return;const packs=detailState.packs,k=cartKey(v.id,mode);await changeQty(k,packs);closeProductDetails();if(cart[k]&&typeof showToast==='function')showToast(`Added ${packs} × ${v.product.name} · ${v.name} · ${MODE_LABEL[mode]}`);}
function closeProductDetails(){$('productDetailOverlay').classList.remove('open');}

let bargainState={pid:null,kg:BARGAIN_MIN_KG,whatsapp:'',status:'idle',sent:null};
async function loadWhatsAppNumber(){const {data,error}=await supabase.from('store_settings').select('key,value').in('key',['whatsapp_number','support_phone']);if(error)return {number:'',error};const get=k=>(data||[]).find(r=>r.key===k)?.value?.value||'';return {number:normalizeWhatsAppNumber(get('whatsapp_number'))||normalizeWhatsAppNumber(get('support_phone')),error:null};}
async function openBargain(pid){const p=currentProduct(pid);if(!p||!bargainOffered(p))return;bargainState={pid,kg:BARGAIN_MIN_KG,whatsapp:'',status:session?.user?'ready':'signin',sent:null};renderBargain();$('bargainOverlay').classList.add('open');$('bargainOverlay').setAttribute('aria-hidden','false');const r=await loadWhatsAppNumber();if(bargainState.pid!==pid)return;bargainState.whatsapp=r.number;renderBargainStatus();}
function closeBargain(){$('bargainOverlay').classList.remove('open');$('bargainOverlay').setAttribute('aria-hidden','true');}
function renderBargain(){
 const p=currentProduct(bargainState.pid),rv=bargainRateVariant(p);if(!p||!rv)return;const rate=perKgPaise(rv),kg=bargainState.kg;
 $('bargainBody').innerHTML=`<div class="sheet-grip" aria-hidden="true"></div><div class="modal-head"><div class="ttl"><div class="n">Bargain · ${esc(p.name)}</div><div class="u">Bulk price request · ${BARGAIN_MIN_KG}–${BARGAIN_MAX_KG} kg</div></div><button class="icon-btn" aria-label="Close bargain panel" onclick="closeBargain()">${ic('x')}</button></div><div class="form-field"><label for="bargainKg">How much do you need?</label><div class="bargain-kg" id="bargainKgLabel">${formatKg(kg)}</div><input id="bargainKg" class="range-input" type="range" min="${BARGAIN_MIN_KG}" max="${BARGAIN_MAX_KG}" step="${BARGAIN_STEP_KG}" value="${kg}" aria-valuetext="${kg} kg" oninput="onBargainKg(this.value)"><div class="range-ends"><span>${BARGAIN_MIN_KG} kg</span><span>${BARGAIN_MAX_KG} kg</span></div></div><div class="sum-row"><span>Regular rate</span><span>${fmt(rupees(rate))}/kg <span class="muted">(${esc(rv.name)} price)</span></span></div><div class="sum-row total"><span>Regular estimated price</span><b id="bargainEstimate">${fmt(rupees(bargainEstimatePaise(rate,kg)))}</b></div><div class="form-field" style="margin-top:.8rem"><label for="bargainOffer">Your total offer (₹)</label><input id="bargainOffer" type="number" inputmode="decimal" min="1" step="0.01" placeholder="Enter your total price" oninput="updateBargainSummary()"></div><div class="sum-row total"><span>Your total offer</span><b id="bargainOfferTotal">—</b></div><div class="inline-note" id="bargainOfferNote"></div><div class="form-field"><label for="bargainNote">Note for the store (optional)</label><input id="bargainNote" maxlength="500" placeholder="e.g. weekly order for my hotel"></div><div id="bargainMsg"></div><button class="primary-btn" id="bargainSendBtn" onclick="sendBargainRequest()">Send offer to TaajaMandi</button><div id="bargainWhatsApp"></div><p class="inline-note"><b>Disclaimer:</b> A price request is only an enquiry, not an order. It does not reserve stock or change prices. If TaajaMandi accepts, you still confirm your basket and complete checkout separately. No order is placed automatically.</p>`;
 renderBargainStatus();updateBargainSummary();
}
function renderBargainStatus(){const msg=$('bargainMsg'),btn=$('bargainSendBtn');if(!msg||!btn)return;const s=bargainState.status;btn.disabled=s==='sending'||s==='sent';btn.textContent=s==='signin'?'Sign in to send your offer':s==='sending'?'Sending…':s==='sent'?'Offer sent':'Send offer to TaajaMandi';msg.innerHTML=s==='sent'?'<div class="msg ok">Offer sent. We will reply in <b>My bargains</b> (account menu). You must accept any counter-offer yourself.</div><button class="ghost-btn" onclick="closeBargain();closeProductDetails();openMyBargains()">View my bargains</button>':'';const wa=$('bargainWhatsApp');if(wa)wa.innerHTML=bargainState.whatsapp&&s==='sent'?`<a class="ghost-btn" style="display:block;text-align:center" target="_blank" rel="noopener" href="https://wa.me/${esc(bargainState.whatsapp)}">Also chat with us on WhatsApp</a>`:'';}
function onBargainKg(value){const kg=Number(value);if(!Number.isFinite(kg))return;bargainState.kg=kg;const p=currentProduct(bargainState.pid),rv=bargainRateVariant(p);if(!rv)return;$('bargainKgLabel').textContent=formatKg(kg);$('bargainKg').setAttribute('aria-valuetext',kg+' kg');$('bargainEstimate').textContent=fmt(rupees(bargainEstimatePaise(perKgPaise(rv),kg)));updateBargainSummary();}
function updateBargainSummary(){const p=currentProduct(bargainState.pid),rv=bargainRateVariant(p);if(!rv||!$('bargainOffer'))return;const raw=$('bargainOffer').value,kg=bargainState.kg,est=bargainEstimatePaise(perKgPaise(rv),kg);const valid=!bargainError(kg,raw);$('bargainOfferTotal').textContent=valid?`${fmt(Number(raw))} · ${fmt(Number(raw)/kg)}/kg`:'—';const offerPaise=rupeesToPaise(raw);$('bargainOfferNote').textContent=!valid||!offerPaise?'':offerPaise>=est?'Your offer is at or above the regular price — you can simply add this to your basket.':`${Math.round((est-offerPaise)/est*100)}% below the regular estimated price.`;}
async function sendBargainRequest(){const p=currentProduct(bargainState.pid),rv=bargainRateVariant(p);if(!p||!rv)return;if(!session?.user){closeBargain();openAuth();showMsg('authMsg','Sign in to send a bargain offer.');return;}const kg=bargainState.kg,raw=$('bargainOffer')?.value||'';const err=bargainError(kg,raw);if(err){showMsg('bargainMsg',err);return;}const offer=rupeesToPaise(raw);bargainState.status='sending';renderBargainStatus();const {data,error}=await supabase.rpc('submit_bargain_request',{p_variant_id:rv.id,p_quantity_kg:kg,p_offer_total_paise:offer,p_note:$('bargainNote')?.value.trim()||null});if(error){bargainState.status='ready';renderBargainStatus();showMsg('bargainMsg',error.message||'Could not send your offer. Please try again.');return;}bargainState.status='sent';bargainState.sent=data;renderBargainStatus();}

// 2 Dec 2026: an accepted offer (approved, or counter-offer accepted) waits for ONLINE payment until payment_due_at.
// Accepting is not an order: the customer pays here, the server verifies the payment, and only then is it confirmed.
function bargainAwaitingPayment(r,o){return ['approved','accepted'].includes(r.status)&&r.payment_due_at&&new Date(r.payment_due_at)>new Date()&&!(o&&['paid','authorized'].includes(o.payment_status));}
function bargainPayState(r,o){if(o&&o.payment_status==='paid')return `Paid · order ${esc(o.order_number)} · ${esc(String(o.status).replaceAll('_',' '))}`;if(o&&o.payment_status==='authorized')return 'Payment being confirmed';if(bargainAwaitingPayment(r,o))return 'Awaiting payment';if(['approved','accepted'].includes(r.status))return 'Payment window closed';return null;}
async function openMyBargains(){if(!session?.user){openAuth();return;}$('bargainsBody').innerHTML='<div class="empty">Loading your bargains…</div>';$('bargainsOverlay').classList.add('open');const [{data:reqs,error},{data:hist}]=await Promise.all([supabase.from('bargain_requests').select('*').order('created_at',{ascending:false}).limit(50),supabase.from('bargain_offer_history').select('bargain_request_id,actor_role,action,amount_paise,note,created_at').order('created_at')]);const oids=(reqs||[]).map(r=>r.order_id).filter(Boolean);const {data:bulkOrders}=oids.length?await supabase.from('orders').select('id,order_number,status,payment_status,total_paise').in('id',oids):{data:[]};const orderOf=r=>(bulkOrders||[]).find(o=>o.id===r.order_id)||null;if(error){$('bargainsBody').innerHTML=`<div class="msg err">${esc(error.message)}</div>`;return;}if(!reqs?.length){$('bargainsBody').innerHTML='<div class="empty">No bargain requests yet. Open a product sold by weight and tap “Bargain for a better price”.</div>';return;}$('bargainsBody').innerHTML=reqs.map(r=>{const counterOpen=r.status==='countered'&&bargainIsOpen(r);const h=(hist||[]).filter(x=>x.bargain_request_id===r.id);return `<div class="admin-card" data-bargain-id="${esc(r.id)}"><div class="section-head"><b>${esc(r.product_name)} · ${esc(formatKg(Number(r.quantity_kg)))}</b><span class="badge-status">${esc(bargainPayState(r,orderOf(r))||(r.status==='countered'&&!counterOpen?BARGAIN_STATUS.expired:BARGAIN_STATUS[r.status]||r.status))}</span></div><div class="sum-row"><span>Regular estimate</span><span>${fmt(rupees(r.regular_estimate_paise))}</span></div><div class="sum-row"><span>Your offer</span><span>${fmt(rupees(r.offer_total_paise))}</span></div>${r.counter_total_paise?`<div class="sum-row total"><span>Counter-offer</span><b>${fmt(rupees(r.counter_total_paise))}</b></div>`:''}${r.agreed_total_paise?(bargainAwaitingPayment(r,orderOf(r))?`<div class="msg ok">Agreed total: <b>${fmt(rupees(r.agreed_total_paise))}</b> for ${esc(formatKg(Number(r.quantity_kg)))}. Pay online by ${esc(new Date(r.payment_due_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))} to place this bulk order. Bulk orders are prepaid; cash on delivery is not available.</div><div class="admin-actions"><button class="primary-btn small-btn" type="button" onclick="openBargainCheckout('${esc(r.id)}')">Review and pay</button></div>`:`<div class="inline-note">Agreed total: ${fmt(rupees(r.agreed_total_paise))}</div>`):''}${r.admin_reason?`<div class="inline-note">Store note: ${esc(r.admin_reason)}</div>`:''}${r.expires_at&&r.status==='countered'?`<div class="inline-note">Counter-offer valid until ${esc(new Date(r.expires_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))}</div>`:''}<div class="admin-actions">${counterOpen?`<button class="small-btn" onclick="respondBargain('${r.id}','accept')">Accept counter-offer</button><button class="small-btn danger" onclick="respondBargain('${r.id}','decline')">Decline</button>`:''}${bargainIsOpen(r)?`<button class="small-btn danger" onclick="respondBargain('${r.id}','cancel')">Cancel request</button>`:''}</div><details><summary class="inline-note">History</summary>${h.map(x=>`<div class="inline-note">${esc(new Date(x.created_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))} · ${esc(x.actor_role)} ${esc(x.action)}${x.amount_paise?' · '+fmt(rupees(x.amount_paise)):''}${x.note?' · '+esc(x.note):''}</div>`).join('')}</details></div>`;}).join('');}
function closeMyBargains(){$('bargainsOverlay').classList.remove('open');}
// Bulk checkout: address, GPS, area and delivery (Instant today or Advance date); payment is online only.
let bargainCheckout={id:null,offer:null,placing:false};
async function openBargainCheckout(id){const {data:r,error}=await supabase.from('bargain_requests').select('*').eq('id',id).maybeSingle();if(error||!r){notify('Could not open this offer. Please try again.');return;}if(!bargainAwaitingPayment(r,null)){notify('This offer is no longer waiting for payment.');return;}
 const onlineOk=await onlinePaymentsEnabled();await loadZones();closeMyBargains();bargainCheckout={id,offer:r,placing:false};checkoutState={zoneOk:false,gpsOk:false,placing:false,mixed:false,key:null,bargain:true};
 const today=taajaTodayIndia(),rules=taajaBookingRules(today),v=currentVariant(r.variant_id),inst=v&&modeAllowed(v,'instant'),adv=v&&modeAllowed(v,'advance');
 $('checkoutBody').innerHTML=`<div class="ck-group" data-group="bulk"><div class="cart-group-head"><b>Bulk order</b><span>${esc(r.product_name)} · ${esc(formatKg(Number(r.quantity_kg)))}</span><span class="cart-group-sub">${fmt(rupees(r.agreed_total_paise))}</span></div><div class="inline-note">Negotiated price. Pay online by ${esc(new Date(r.payment_due_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))}. The order is confirmed only after the payment is verified.</div></div><div class="form-field"><label>Recipient name</label><input id="ckName" value="${esc(profile?.full_name||'')}"></div><div class="form-field"><label>Mobile number</label><input id="ckPhone" value="${esc(profile?.phone||'')}" maxlength="10" inputmode="numeric"></div><div class="form-field"><label>Delivery location (required)</label><div class="gps-row"><button type="button" id="ckGpsBtn" onclick="captureCheckoutLocation()">Use my current location</button><span class="gps-status" id="gpsStatus" aria-live="polite">Your GPS location is required.</span></div></div><input type="hidden" id="ckLatitude"><input type="hidden" id="ckLongitude"><div class="form-field"><label>House / flat, street</label><input id="ckAddr"></div><div class="form-field"><label>Landmark (optional)</label><input id="ckLandmark"></div><div class="form-field"><label>Delivery area</label><select id="ckZone" onchange="onZoneChange()"><option value="">Choose an active delivery area</option>${zones.map(z=>`<option value="${z.id}">${esc(zoneOptionLabel(z))}</option>`).join('')}</select></div><div id="zoneMsg"></div><div class="form-field"><label>Delivery</label><div class="pay-option"><input type="radio" id="dt_same_day" name="deliveryType" value="same_day" ${inst?'checked':'disabled'} onchange="onDeliveryTypeChange()"><label for="dt_same_day">Instant delivery (today)${inst?'':' — '+esc(modeReason(v,'instant'))}</label></div><div class="pay-option"><input type="radio" id="dt_advance" name="deliveryType" value="advance" ${!inst&&adv?'checked':''} ${adv?'':'disabled'} onchange="onDeliveryTypeChange()"><label for="dt_advance">Advance delivery (choose a date)</label></div><input id="ckDeliveryDate" type="date" style="width:100%;padding:12px;border:1px solid var(--border);border-radius:10px" oninput="onDeliveryDateChange()" onchange="onDeliveryDateChange()"><div class="delivery-date-display" id="ckDeliveryDateText" aria-live="polite"></div></div><textarea id="ckNote" hidden></textarea>${onlineOk?'<div class="inline-note">Payment: online (UPI, cards, net banking). Cash on delivery is not available for bulk orders.</div>':'<div class="msg err">Online payment is not available right now, so bulk orders cannot be paid yet. Please try again later.</div>'}<div class="inline-note" id="ckBlockers" aria-live="polite"></div><button class="primary-btn" id="placeOrderBtn" onclick="placeBargainOrder()" disabled>Pay ${fmt(rupees(r.agreed_total_paise))} online</button>`;
 $('checkoutOverlay').classList.add('open');$('ckDeliveryDate').value=inst?today:rules.minAdvance;onDeliveryTypeChange();autoPickSingleZone();if(!onlineOk)$('placeOrderBtn').disabled=true;
 if(lastGps&&lastGps.status==='ok'&&Date.now()-lastGps.at<15*60*1000)applyCheckoutGps(lastGps,true);updatePlaceOrderState();}
async function placeBargainOrder(){if(bargainCheckout.placing)return;const r=bargainCheckout.offer;if(!r)return;
 const name=$('ckName').value.trim(),phone=$('ckPhone').value.trim(),addr=$('ckAddr').value.trim(),z=zones.find(x=>x.id===$('ckZone').value);
 if(!name||!/^\d{10}$/.test(phone)||!addr||!z){notify('Please enter recipient name, valid 10-digit phone, street address and delivery area.');return;}
 if(!validateTaajaGps()){notify('Please share your GPS location. Orders are available only inside our delivery area.');return;}
 const type=selectedDeliveryType(),date=$('ckDeliveryDate').value,err=taajaBookingError(taajaTodayIndia(),type,date);if(err){notify(err);return;}
 const btn=$('placeOrderBtn');bargainCheckout.placing=true;checkoutState.placing=true;btn.disabled=true;btn.textContent='Preparing payment…';let createdAddressId=null;
 try{const lat=Number($('ckLatitude').value),lng=Number($('ckLongitude').value);
  const {data:a,error:ae}=await supabase.from('addresses').insert({user_id:session.user.id,label:'Home',recipient_name:name,phone,address_line1:addr,landmark:$('ckLandmark').value.trim()||null,area:z.name,city:'Hyderabad',state:'Telangana',pincode:'',latitude:lat,longitude:lng,is_default:false}).select('id').single();if(ae)throw ae;createdAddressId=a.id;
  const res=await supabase.functions.invoke('create-order',{body:{mode:'bargain',bargain_id:r.id,address_id:a.id,delivery_zone_id:z.id,delivery_type:type,requested_delivery_date:date}});let d=res.data;if(res.error){try{d=await res.error.context.json();}catch(e){d=null;}}
  if(!d?.success||!d?.order)throw new Error(d?.error||'Your bulk order could not be prepared.');
  if(!d.order.duplicate)createdAddressId=null;
  closeCheckout();bargainCheckout.placing=false;checkoutState.placing=false;notify('Opening secure Razorpay payment…');payOnline(d.order.order_id,d.order.order_number,null);
 }catch(e){console.error(e);if(createdAddressId)await supabase.from('addresses').delete().eq('id',createdAddressId).eq('user_id',session.user.id);notify(e.message||'Your bulk order could not be prepared.');bargainCheckout.placing=false;checkoutState.placing=false;btn.textContent=`Pay ${fmt(rupees(r.agreed_total_paise))} online`;updatePlaceOrderState();}}
async function respondBargain(id,action){if(action==='accept'&&!confirm('Accept this counter-offer? You will then pay online to place the bulk order (cash on delivery is not available).'))return;if(action!=='accept'&&!confirm(action==='cancel'?'Cancel this bargain request?':'Decline this counter-offer?'))return;const {error}=await supabase.rpc('respond_bargain_request',{p_request_id:id,p_action:action,p_note:null});if(error){notify(error.message);return;}await openMyBargains();}

// Header: signed in = profile icon (no name or email shown) + membership icon beside it; signed out = Sign in.
function renderAcctBtn(){const b=$('acctBtn'),m=$('memberBtn');if(session){b.innerHTML=ic('user');b.classList.add('icon-mode');b.setAttribute('aria-label','My account');b.title='My account';}else{b.textContent='Sign in';b.classList.remove('icon-mode');b.removeAttribute('aria-label');b.removeAttribute('title');}if(m){m.hidden=!session;m.onclick=()=>openMembership();m.classList.toggle('is-member',!!session&&typeof membership!=='undefined'&&membership.status==='active');}$('acctBtn').onclick=session?openAccountPanel:openAuth;}
async function loadIdentity(){
 if(!session?.user){profile=null;roles=[];zoneAdminZones=[];renderAcctBtn();return;}
 const uid=session.user.id;
 const [{data,error},za]=await Promise.all([supabase.functions.invoke('get-my-role'),Promise.resolve(supabase.from('zone_admins').select('zone_id').eq('user_id',uid)).catch(()=>({data:[]}))]);
 if(error){console.error('Role lookup failed',error);roles=[];profile=null;}else{roles=data.roles||[];profile=data.profile||null;}
 zoneAdminZones=session?.user?.id===uid&&!za?.error?(za?.data||[]).map(r=>r.zone_id):[];
 if(typeof uiView!=='undefined'&&uiView==='profile'&&typeof renderProfile==='function')renderProfile(); // staff tools appear once roles are known
 renderAcctBtn();
}
// 4 Dec 2026: staff tools live on the Account page (not in the customer header). Access is still decided by the server.
function staffAccess(){const z=typeof zoneAdminZones!=='undefined'?zoneAdminZones:[];const admin=roles.some(r=>['admin','manager'].includes(r));return {admin,zone:!admin&&z.length>0,delivery:roles.includes('delivery_staff')};}
function openAuth(){authMode='signin';authMethod='email';otpPendingPhone='';renderAuth();$('authOverlay').classList.add('open');}
function closeAuth(){$('authOverlay').classList.remove('open');}
function renderAuth(){
 const isSignup=authMode==='signup';
 const isForgot=authMode==='forgot';
 $('authBody').innerHTML=`<div class="modal-head"><div class="ttl"><div class="n">${isForgot?'Reset password':isSignup?'Create your account':'Welcome to TaajaMandi'}</div><div class="u">${isForgot?'We will email you a password reset link':isSignup?'Create an account with either method':'Sign in to order fresh produce'}</div></div><button class="icon-btn" aria-label="Close" onclick="closeAuth()">${ic('x')}</button></div>${!isForgot?`<div class="auth-tabs"><button class="${authMethod==='email'?'active':''}" onclick="setAuthMethod('email')">Email & password</button><button class="${authMethod==='phone'?'active':''}" onclick="setAuthMethod('phone')">Mobile OTP</button></div>`:''}${isForgot||authMethod==='email'?`<div class="form-field"><label>Email address</label><input id="authEmail" type="email" autocomplete="email" placeholder="you@example.com"></div>`:`<div class="form-field"><label>Mobile number</label><input id="authPhone" type="tel" autocomplete="tel" inputmode="tel" placeholder="10-digit mobile number" maxlength="16" value="${esc(otpPendingPhone.replace(/^\+91/,''))}"></div>`}${isSignup?`<div class="form-field"><label>Full name</label><input id="authName" autocomplete="name" placeholder="Your name"></div>`:''}${authMethod==='email'&&!isForgot?`<div class="form-field"><label>Password</label><input id="authPassword" type="password" autocomplete="${isSignup?'new-password':'current-password'}" placeholder="${isSignup?'At least 8 characters':'Your password'}"></div>`:''}${authMethod==='phone'&&!isForgot&&otpPendingPhone?`<div class="form-field"><label>6-digit OTP</label><input id="authOtp" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="Enter OTP"></div>`:''}<div id="authMsg"></div><button class="primary-btn" onclick="submitAuth()">${isForgot?'Send reset link':authMethod==='phone'?(otpPendingPhone?'Verify OTP':'Send OTP'):isSignup?'Create account':'Sign in'}</button><div class="admin-actions">${authMode!=='signin'?'<button class="small-btn" onclick="setAuthMode(\'signin\')">Back to sign in</button>':''}${authMode==='signin'&&authMethod==='email'?'<button class="small-btn" onclick="setAuthMode(\'signup\')">Create account</button><button class="small-btn" onclick="setAuthMode(\'forgot\')">Forgot password?</button>':''}${authMethod==='phone'&&otpPendingPhone?'<button class="small-btn" onclick="resendPhoneOtp()">Resend OTP</button>':''}</div>${authMethod==='phone'?'<p class="inline-note">Mobile OTP requires phone authentication and an SMS provider to be enabled in the existing Supabase project.</p>':''}`;
}
function setAuthMethod(method){authMethod=method;otpPendingPhone='';renderAuth();}
function setAuthMode(mode){authMode=mode;otpPendingPhone='';renderAuth();}
function clearAuthUrl(){if(/access_token|type=|error/.test(location.hash))history.replaceState(null,'',location.pathname+location.search);}
function openPasswordRecovery(){authMode='recover';$('authBody').innerHTML=`<div class="modal-head"><div class="ttl"><div class="n">Set a new password</div><div class="u">Choose a new password for your account</div></div><button class="icon-btn" aria-label="Close" onclick="closeAuth()">${ic('x')}</button></div><div class="form-field"><label>New password</label><input id="newPassword" type="password" autocomplete="new-password" placeholder="At least 8 characters"></div><div class="form-field"><label>Confirm new password</label><input id="newPassword2" type="password" autocomplete="new-password" placeholder="Repeat the new password"></div><div id="authMsg"></div><button class="primary-btn" id="newPasswordBtn" onclick="submitNewPassword()">Save new password</button>`;$('authOverlay').classList.add('open');}
async function submitNewPassword(){const p=$('newPassword')?.value||'',p2=$('newPassword2')?.value||'';if(p.length<8){showMsg('authMsg','Use at least 8 characters.');return;}if(p!==p2){showMsg('authMsg','The two passwords do not match.');return;}const btn=$('newPasswordBtn');if(btn)btn.disabled=true;try{const {error}=await supabase.auth.updateUser({password:p});if(error)throw error;passwordRecoveryPending=false;clearAuthUrl();closeAuth();notify('Your password has been updated.');}catch(e){showMsg('authMsg',e.message||'Your password could not be updated. Request a new reset link.');}finally{if(btn)btn.disabled=false;}}
function normalizeIndianPhone(value){let digits=String(value||'').replace(/\D/g,'');if(digits.startsWith('91')&&digits.length===12)return '+'+digits;if(digits.length===10)return '+91'+digits;return '';}
async function resendPhoneOtp(){const phone=otpPendingPhone;if(!phone)return;const {error}=await supabase.auth.signInWithOtp({phone});if(error){showMsg('authMsg',error.message);return;}showMsg('authMsg','A new OTP was requested. Check your SMS messages.',true);}
async function submitAuth(){
 const email=$('authEmail')?.value.trim().toLowerCase()||'',password=$('authPassword')?.value||'';
 try{
  if(authMode==='forgot'){if(!email){showMsg('authMsg','Enter your email address.');return;}const {error}=await supabase.auth.resetPasswordForEmail(email,{redirectTo:location.origin});if(error)throw error;showMsg('authMsg','Password reset email sent. Check your inbox.',true);return;}
  if(authMethod==='phone'){
   if(!otpPendingPhone){const phone=normalizeIndianPhone($('authPhone')?.value);if(!phone){showMsg('authMsg','Enter a valid 10-digit Indian mobile number.');return;}const otpOptions=authMode==='signup'?{data:{full_name:$('authName')?.value.trim()||''},shouldCreateUser:true}:{shouldCreateUser:false};const {error}=await supabase.auth.signInWithOtp({phone,options:otpOptions});const unknown=!!error&&authMode!=='signup'&&/signups? not allowed|user not found/i.test(error.message||'');if(error&&!unknown)throw error;otpPendingPhone=phone;renderAuth();showMsg('authMsg','If this number has a TaajaMandi account, an OTP is on its way. Enter the 6-digit code from your SMS. New here? Go back and choose Create account.',true);return;}
   const token=$('authOtp')?.value.trim()||'';if(!/^\d{6}$/.test(token)){showMsg('authMsg','Enter the 6-digit OTP.');return;}const {error}=await supabase.auth.verifyOtp({phone:otpPendingPhone,token,type:'sms'});if(error)throw error;otpPendingPhone='';closeAuth();return;
  }
  if(!email){showMsg('authMsg','Enter your email address.');return;}
  if(authMode==='signup'){const name=$('authName').value.trim();if(!name||password.length<8){showMsg('authMsg','Enter your name and a password with at least 8 characters.');return;}const {data,error}=await supabase.auth.signUp({email,password,options:{data:{full_name:name}}});if(error)throw error;if(data.session){closeAuth();notify('Your account has been created.');}else{showMsg('authMsg','Account created. Please confirm your email using the link we sent, then sign in.',true);return;}}
  else{const {error}=await supabase.auth.signInWithPassword({email,password});if(error)throw error;closeAuth();}
 }catch(e){showMsg('authMsg',e.message||'Authentication failed.');}
}
// Account panel: shows only fields that exist (name, email, phone, saved address, membership) and the existing actions.
async function accountAddressText(){if(!session?.user)return '';try{const {data}=await supabase.from('addresses').select('label,address_line1,area,city').eq('user_id',session.user.id).order('is_default',{ascending:false}).order('created_at',{ascending:false}).limit(1);const a=data?.[0];return a?[a.label,[a.address_line1,a.area,a.city].filter(Boolean).join(', ')].filter(Boolean).join(': '):'';}catch(e){return '';}}
function accountMembershipText(){const m=typeof membership==='undefined'?null:membership;if(!m)return '';if(m.status==='active')return `${m.plan_name||'Membership'} · ${Number(m.remaining)} of ${Number(m.free_deliveries)} free deliveries left`;if(m.status==='pending')return 'Waiting for payment confirmation';return 'Not a member';}
function renderAccountPanel(addr){const name=profile?.full_name||'Customer',email=profile?.email||session?.user?.email||'',phone=profile?.phone||session?.user?.phone||'';const row=(k,v)=>v?`<div class="sum-row"><span>${esc(k)}</span><span>${esc(v)}</span></div>`:'';$('authBody').innerHTML=`<div class="modal-head"><div class="icon">${esc(name.charAt(0).toUpperCase())}</div><div class="ttl"><div class="n">${esc(name)}</div><div class="u">My account</div></div><button class="icon-btn" aria-label="Close" onclick="closeAuth()">${ic('x')}</button></div><div class="acct-panel-rows" id="acctPanelRows">${row('Email',email)}${row('Phone',phone)}${row('Saved address',addr)}${row('Membership',accountMembershipText())}</div><button class="primary-btn" onclick="closeAuth();openOrders()">My orders</button><button class="ghost-btn" onclick="closeAuth();openMembership()">Membership</button><button class="ghost-btn" onclick="closeAuth();openMyBargains()">My bargains</button><button class="ghost-btn" onclick="updateMyProfile()">Update profile name</button><button class="ghost-btn" onclick="signOut()">Sign out</button>`;}
// Full-page profile (Dec 2026): the small account popup is replaced by the profile page (ui.js renderProfile).
async function openAccountPanel(){if(!session){openAuth();return;}if(typeof showProfile==='function'){showProfile();return;}renderAccountPanel('');$('authOverlay').classList.add('open');const addr=await accountAddressText();if(addr&&$('authOverlay').classList.contains('open')&&$('acctPanelRows'))renderAccountPanel(addr);}
async function updateMyProfile(){const name=prompt('Enter your full name',profile?.full_name||'');if(!name)return;const {error}=await supabase.from('profiles').update({full_name:name.trim(),updated_at:new Date().toISOString()}).eq('id',session.user.id);if(error){notify(error.message);return;}await loadIdentity();openAccountPanel();}
async function signOut(){await supabase.auth.signOut();closeAuth();cart={};renderCart();renderCartCount();if(typeof showView==='function')showView('home');}

async function loadZones(){const [z,s]=await Promise.all([supabase.from('delivery_zones').select('id,name,pincode,areas,delivery_fee_paise,free_delivery_min_paise,minimum_order_paise,estimated_minutes').eq('is_active',true).order('name'),supabase.from('delivery_slots').select('id,zone_id,label,starts_at,ends_at').eq('is_active',true).order('starts_at')]);zones=z.data||[];slots=s.data||[];$('zoneList').innerHTML=zones.map(x=>`<span class="zone on">${esc(x.name)}</span>`).join('')||'<span class="muted">Delivery zones are being configured.</span>';}
// Delivery boundary and booking rules live in js/rules.js (TAAJA_RULES) (same 7.4 km circle as create-order; the previous 120-point polygon approximated it).



let checkoutState={zoneOk:false,gpsOk:false,placing:false,mixed:false,key:null};
function newCheckoutKey(){try{if(crypto?.randomUUID)return 'ck-'+crypto.randomUUID();}catch(e){}return 'ck-'+Date.now().toString(36)+Math.random().toString(36).slice(2,12);}
// Mixed basket (Instant + Advance): one form, two delivery groups, one payment, one delivery fee.
function groupDeliveryHtml(rules,slotOpts){const today=taajaTodayIndia(),sub=m=>fmt(rupees(cartPricing(null,m).payable));return `<div class="form-field ck-groups"><label>Delivery</label><div class="ck-group" data-group="instant"><div class="cart-group-head"><b>${ic('zap')}Instant delivery</b><span>Today, ${esc(taajaFormatDate(today)||today)}</span><span class="cart-group-sub">${sub('instant')}</span></div><label for="ckSlotInstant">Slot (optional)</label><select id="ckSlotInstant"><option value="">Any available slot</option>${slotOpts}</select></div><div class="ck-group" data-group="advance"><div class="cart-group-head"><b>${ic('calendar')}Advance booking</b><span>Choose a date</span><span class="cart-group-sub">${sub('advance')}</span></div><label for="ckAdvanceDate">Delivery date</label><input id="ckAdvanceDate" type="date" min="${esc(rules.minAdvance)}" value="${esc(rules.minAdvance)}" oninput="updatePlaceOrderState()" onchange="updatePlaceOrderState()"><label for="ckSlotAdvance">Slot (optional)</label><select id="ckSlotAdvance"><option value="">Any available slot</option>${slotOpts}</select></div><div class="inline-note">You pay once. Instant and Advance items arrive as two deliveries, each tracked separately. One delivery fee for the whole basket.</div></div>`;}
function checkoutDateError(){const today=taajaTodayIndia();if(checkoutState.mixed)return taajaBookingError(today,'same_day',today)||taajaBookingError(today,'advance',$('ckAdvanceDate')?.value||'');return taajaBookingError(today,selectedDeliveryType(),$('ckDeliveryDate')?.value||'');}
// Products whose instant (same_day) or next-day (advance) delivery is switched off block that option for the basket.
function basketModeBlock(){const bm=basketModes();if(bm.instant&&!bm.advance)return {same_day:'',advance:'your basket is set for Instant delivery'};if(bm.advance&&!bm.instant)return {same_day:'your basket is set for Advance delivery',advance:''};const names={same_day:[],advance:[]};for(const [,x] of cartEntries()){const p=products.find(pp=>pp.variants.some(v=>v.id===x.variant?.id));if(!p)continue;const m=deliveryModes(p);if(!m.instant)names.same_day.push(p.name);if(!m.nextDay)names.advance.push(p.name);}const say=a=>a.length?'not available for '+[...new Set(a)].slice(0,3).join(', ')+(a.length>3?'…':''):'';return {same_day:say(names.same_day),advance:say(names.advance)};}
function selectedDeliveryType(){return document.querySelector('input[name="deliveryType"]:checked')?.value||'';}
function onDeliveryTypeChange(){const today=taajaTodayIndia(),rules=taajaBookingRules(today),type=selectedDeliveryType()||rules.defaultType,date=$('ckDeliveryDate');if(!date)return;if(rules.fixedDate){date.value=rules.fixedDate;date.min=rules.fixedDate;date.max=rules.fixedDate;date.disabled=true;}else if(type==='same_day'){date.value=today;date.min=today;date.max=today;date.disabled=true;}else{date.disabled=false;date.min=rules.minAdvance;date.removeAttribute('max');if(!date.value||date.value<rules.minAdvance)date.value=rules.minAdvance;}onDeliveryDateChange();}
function onDeliveryDateChange(){const type=selectedDeliveryType(),date=$('ckDeliveryDate')?.value||'',err=taajaBookingError(taajaTodayIndia(),type,date),out=$('ckDeliveryDateText');if(out)out.innerHTML=err?`<span class="msg err">${esc(err)}</span>`:`Requested delivery date<br><b>${esc(taajaFormatDate(date))}</b> · ${taajaDeliveryTypeLabel(type)}`;updatePlaceOrderState();}
function updatePlaceOrderState(){const btn=$('placeOrderBtn');if(!btn||checkoutState.placing)return;if(!checkoutState.bargain)btn.textContent=payButtonLabel();const blockers=[];if(!checkoutState.gpsOk)blockers.push('share a GPS location inside our delivery area');if(!checkoutState.zoneOk)blockers.push('choose your delivery area');if(checkoutDateError())blockers.push('choose a valid delivery date');if(!checkoutState.bargain&&giftRequiresOnline()){const c=typeof chosenFreeOffer==='function'?chosenFreeOffer():null;if(!c)blockers.push('remove the free item that is no longer available');else if(!document.getElementById('pay_online'))blockers.push('remove the free item (online payment is not available right now)');}btn.disabled=blockers.length>0;const b=$('ckBlockers');if(b)b.textContent=blockers.length?'To place your order: '+blockers.join(', ')+'.':'';}
let lastGps=null;
function requestGps(){return new Promise(resolve=>{if(!navigator.geolocation){resolve({status:'unsupported'});return;}navigator.geolocation.getCurrentPosition(pos=>{const r={status:'ok',lat:pos.coords.latitude,lng:pos.coords.longitude,accuracy:pos.coords.accuracy,inside:taajaInsideBoundary(pos.coords.latitude,pos.coords.longitude),at:Date.now()};lastGps=r;resolve(r);},err=>resolve({status:err?.code===1?'denied':err?.code===3?'timeout':'unavailable'}),{enableHighAccuracy:true,timeout:12000,maximumAge:60000});});}
function gpsResultText(r){if(r.status==='ok')return r.inside?{state:'ok',title:'Serviceable',msg:'Your location is inside the TaajaMandi delivery area. You can order for delivery here.'}:{state:'outside',title:'Coming soon',msg:"Your location is outside our delivery area, so we can't take orders here yet. We're expanding — please check again soon."};if(r.status==='denied')return {state:'denied',title:'Location access blocked',msg:'Ordering needs your GPS location. Please allow location access for this site in your browser settings, then check again.'};if(r.status==='unsupported')return {state:'error',title:'GPS not available',msg:"This browser can't share your GPS location, which ordering requires. Please try another browser or phone."};return {state:'error',title:"Couldn't get your location",msg:'Turn on location / GPS on your device and try again.'};}
function validateTaajaGps(){const lat=Number($('ckLatitude')?.value),lng=Number($('ckLongitude')?.value);return Number.isFinite(lat)&&Number.isFinite(lng)&&taajaInsideBoundary(lat,lng);}

async function openCheckout(){
 closeCart();if(!session?.user){openAuth();showMsg('authMsg','Sign in to complete your order.');return;}
 if(!cartEntries().length){notify('Your basket is empty.');return;}
 if(cartQuarantine.length){notify('An item in your basket needs your attention before you can check out. Open your basket to remove it or choose a quantity.');openCart();return;}
 if(unavailableCartLines().length){notify(unavailableCartLines().some(([,c])=>!orderable(liveVariant(c)))?'Some sizes in your basket are unavailable today. Remove them to continue.':'Some items cannot be delivered the way you chose. Move or remove them to continue.');openCart();return;}
 if(unchosenCartLines().length){notify('Choose Instant or Advance delivery for every item in your basket.');openCart();return;}
 await loadZones();const onlineOk=await onlinePaymentsEnabled();couponState={code:null,discount:0};
 const today=taajaTodayIndia(),rules=taajaBookingRules(today),bm=basketModes(),mixed=bm.instant&&bm.advance;checkoutState={zoneOk:false,gpsOk:false,placing:false,mixed,key:newCheckoutKey()};
 const wantType=bm.advance&&!bm.instant?'advance':bm.instant&&!bm.advance?'same_day':rules.defaultType;
 const slotOpts=slots.map(s=>`<option value="${s.id}" data-zone="${s.zone_id||''}">${esc(s.label)}</option>`).join('');
 const zoneOpts=zones.map(z=>`<option value="${z.id}">${esc(zoneOptionLabel(z))}</option>`).join('');
 const modeBlock=basketModeBlock();
 const typeOpt=(value,label,offLabel)=>{const blocked=modeBlock[value];const off=!rules.types.includes(value)||!!blocked;if(blocked)offLabel=blocked;return `<div class="pay-option"><input type="radio" id="dt_${value}" name="deliveryType" value="${value}" ${value===wantType?'checked':''} ${off?'disabled':''} onchange="onDeliveryTypeChange()"><label for="dt_${value}">${label}${off&&offLabel?` <span class="muted">— ${offLabel}</span>`:''}</label></div>`;};
 $('checkoutBody').innerHTML=`<div class="form-field"><label>Recipient name</label><input id="ckName" value="${esc(profile?.full_name||'')}" placeholder="Full name"></div><div class="form-field"><label>Mobile number</label><input id="ckPhone" value="${esc(profile?.phone||'')}" placeholder="10-digit mobile" maxlength="10" inputmode="numeric"></div><div class="form-field"><label>Delivery location (required)</label><div class="gps-row"><button type="button" id="ckGpsBtn" onclick="captureCheckoutLocation()">◎ Use my current location</button><span class="gps-status" id="gpsStatus" aria-live="polite">Your GPS location is required to place an order. We deliver only inside our approved delivery area.</span></div></div><input type="hidden" id="ckLatitude"><input type="hidden" id="ckLongitude"><div class="form-field"><label>House / flat, street</label><input id="ckAddr" placeholder="House number, street"></div><div class="form-field"><label>Landmark (optional)</label><input id="ckLandmark" placeholder="Near…"></div><p class="inline-note">The written address helps our rider find your door. Serviceability is always checked using your GPS location.</p><div class="form-field"><label>Choose your delivery area</label><select id="ckZone" onchange="onZoneChange()"><option value="">Choose an active delivery area</option>${zoneOpts}</select></div><div id="zoneMsg"></div>${mixed?groupDeliveryHtml(rules,slotOpts):`<div class="form-field"><label>Delivery type</label>${typeOpt('same_day','Instant delivery (today, 2–3 hours)','starts 1 December')}${typeOpt('advance','Advance delivery (choose a date)','')}<label for="ckDeliveryDate" style="margin-top:.6rem">Requested delivery date</label><input id="ckDeliveryDate" type="date" style="width:100%;padding:12px;border:1px solid var(--border);border-radius:10px;background:var(--surface-alt);color:var(--text)" oninput="onDeliveryDateChange()" onchange="onDeliveryDateChange()"><div class="delivery-date-display" id="ckDeliveryDateText" aria-live="polite"></div><small class="muted" id="deliveryRuleHint">${esc(rules.hint)} Dates use India time (Asia/Kolkata).</small></div><div class="form-field"><label>Delivery slot (optional)</label><select id="ckSlot"><option value="">Any available slot</option>${slotOpts}</select></div>`}<div class="form-field"><label>Delivery instructions (optional)</label><textarea id="ckNote" maxlength="500" placeholder="Gate, floor, directions…"></textarea></div>${paymentOptionsHtml(onlineOk)}<div id="ckGifts"></div>${mixed?'<div class="inline-note">Coupons can be used when the whole basket has one delivery type.</div>':couponBoxHtml()}<div class="sum-row"><span>Items subtotal</span><b>${fmt(cartSubtotal())}</b></div><div class="inline-note" id="ckBlockers" aria-live="polite"></div><button class="primary-btn" id="placeOrderBtn" onclick="placeOrder()" disabled>${esc(payButtonLabel())}</button>`;
 renderCheckoutGifts();
 autoPickSingleZone();
 $('checkoutOverlay').classList.add('open');
 const dateEl=$('ckDeliveryDate');if(dateEl){dateEl.value=wantType==='advance'?rules.minAdvance:rules.defaultDate;onDeliveryTypeChange();}
 if(lastGps&&lastGps.status==='ok'&&Date.now()-lastGps.at<15*60*1000)applyCheckoutGps(lastGps,true);
 updatePlaceOrderState();
}
async function captureCheckoutLocation(){const status=$('gpsStatus'),btn=$('ckGpsBtn');if(!status)return;status.textContent='Requesting location permission…';status.style.color='';if(btn)btn.disabled=true;const r=await requestGps();if(btn)btn.disabled=false;applyCheckoutGps(r,false);}
function applyCheckoutGps(r,fromHome){const status=$('gpsStatus');if(!status)return;const ok=r.status==='ok';$('ckLatitude').value=ok?String(r.lat):'';$('ckLongitude').value=ok?String(r.lng):'';checkoutState.gpsOk=ok&&r.inside&&validateTaajaGps();const t=gpsResultText(r);status.textContent=(fromHome&&ok?'Using the location you checked earlier. ':'')+t.title+' — '+t.msg;status.style.color=t.state==='ok'?'var(--brand-dark)':'var(--tomato)';updatePlaceOrderState();}
// 4 Dec 2026: today there is one delivery zone with several areas, so it is chosen for the customer. The zone only sets
// fees and slots; whether an address can be served is still decided by the GPS check.
function zoneOptionLabel(z){const a=(z.areas||[]).filter(x=>x&&x!==z.name);return a.length?`${z.name} (${a.join(', ')})`:z.name;}
function autoPickSingleZone(){const sel=$('ckZone');if(!sel||zones.length!==1||sel.value)return;sel.value=zones[0].id;onZoneChange();}
function onZoneChange(){const id=$('ckZone').value,z=zones.find(x=>x.id===id);checkoutState.zoneOk=false;if(checkoutState.bargain&&bargainCheckout.offer){const r=bargainCheckout.offer;if(z){const fee=z.free_delivery_min_paise!=null&&r.agreed_total_paise>=Number(z.free_delivery_min_paise)?0:Number(z.delivery_fee_paise||0);$('zoneMsg').innerHTML=`<div class="msg ok">Delivery area ${esc(z.name)}. Delivery: ${fee?fmt(rupees(fee)):'FREE'}. Total to pay online: <b>${fmt(rupees(r.agreed_total_paise+fee))}</b></div>`;checkoutState.zoneOk=true;}else $('zoneMsg').innerHTML='';updatePlaceOrderState();return;}if(!z){$('zoneMsg').innerHTML='';}else{const sub=cartSubtotal()*100;if(sub<Number(z.minimum_order_paise||0)){$('zoneMsg').innerHTML=`<div class="msg err">Minimum order for this area is ${fmt(rupees(z.minimum_order_paise))}.</div>`;}else{const pr=cartPricing(z);$('zoneMsg').innerHTML=`<div class="msg ok">Delivery area ${esc(z.name)}. Delivery fee: ${pr.fee>0?fmt(rupees(pr.fee)):'FREE'}${pr.feeWaived?' · free with your membership':''}${pr.fee>0&&z.free_delivery_min_paise!=null&&pr.payable<Number(z.free_delivery_min_paise)?` (add ${fmt(rupees(Number(z.free_delivery_min_paise)-pr.payable))} more for free delivery)`:''}. ${pr.parts?pr.parts.map(x=>`${MODE_LABEL[x.mode]}: ${fmt(rupees(x.pr.payable))}. `).join(''):''}Total to pay: <b>${fmt(rupees(couponTotal(pr.total)))}</b>${pr.discount?` (includes ${fmt(rupees(pr.discount))} offer savings)`:''}${couponState.code?` · coupon ${esc(couponState.code)} −${fmt(rupees(couponState.discount))}`:''}</div>${cartSummaryRows(pr)}`;checkoutState.zoneOk=true;}}for(const sid of ['ckSlot','ckSlotInstant','ckSlotAdvance']){const slot=$(sid);if(slot){[...slot.options].forEach(o=>{if(o.value)o.hidden=!!(o.dataset.zone&&o.dataset.zone!==id);});}}renderCategories();updatePlaceOrderState();}
function closeCheckout(){$('checkoutOverlay').classList.remove('open');}
// ---- Online payment (launch build 21 Nov 2026). The browser never marks an order paid: payment-ops verifies the
// Razorpay signature AND fetches the payment from Razorpay; the signed webhook records it independently.
let onlinePayCache=null,onlinePayMethods=[];
async function onlinePaymentsEnabled(){if(!session?.user)return false;if(onlinePayCache!==null)return onlinePayCache;try{const {data,error}=await supabase.functions.invoke('payment-ops',{body:{action:'config'}});if(error||!data||typeof data.online_enabled!=='boolean')return false;onlinePayCache=data.online_enabled;onlinePayMethods=Array.isArray(data.methods)?data.methods.filter(x=>typeof x==='string'&&x.length<30).slice(0,8):[];}catch(e){return false;}return onlinePayCache;}
// The methods shown are the ones the Razorpay account reports as enabled (never a hard-coded list).
function onlineMethodsText(){return onlinePayMethods.length?onlinePayMethods.join(', '):'secure Razorpay checkout';}
function paymentOptionsHtml(onlineOk){if(typeof cartFreeOfferId!=='undefined'&&cartFreeOfferId&&!onlineOk)return '';if(typeof cartFreeOfferId!=='undefined'&&cartFreeOfferId&&onlineOk)return '<div class="pay-option"><input type="radio" id="pay_online" name="pay" value="online" checked onchange="onPayMethodChange()"><label for="pay_online">Pay online ('+esc(onlineMethodsText())+') · required for orders with a free item</label></div>';return '<div class="pay-option"><input type="radio" id="pay_cod" name="pay" value="cod" checked onchange="onPayMethodChange()"><label for="pay_cod">Cash on delivery</label></div>'+(onlineOk?'<div class="pay-option"><input type="radio" id="pay_online" name="pay" value="online" onchange="onPayMethodChange()"><label for="pay_online">Pay online now · '+esc(onlineMethodsText())+'</label></div><div class="inline-note">Online orders are prepared after Razorpay confirms the payment.</div>':'<div class="inline-note">Online payment is not available yet. Cash on delivery is available.</div>');}
function selectedPayMethod(){if(giftRequiresOnline())return 'online';return document.querySelector('input[name="pay"]:checked')?.value==='online'?'online':'cod';}
function giftRequiresOnline(){return typeof cartFreeOfferId!=='undefined'&&!!cartFreeOfferId;}
function payButtonLabel(){if(giftRequiresOnline())return 'Continue to payment';return selectedPayMethod()==='online'?'Pay online & place order':'Place COD order';}
function onPayMethodChange(){const b=$('placeOrderBtn');if(b&&!checkoutState.placing)b.textContent=payButtonLabel();}
// Checkout with a chosen free item: online payment only (Cash on Delivery hidden; the server refuses it too).
function renderCheckoutGifts(){const el=$('ckGifts');if(!el)return;const c=typeof chosenFreeOffer==='function'?chosenFreeOffer():null;if(!cartFreeOfferId){el.innerHTML='';return;}if(!c){el.innerHTML='<div class="msg err">The free item you chose is no longer available. Remove it from your basket to continue.</div>';const b=$('placeOrderBtn');if(b)b.disabled=true;return;}const online=!!document.getElementById('pay_online');el.innerHTML=`<div class="sum-row"><span>${ic('gift')} ${esc(c.o.title)}: ${esc(c.v.product.name)} · ${esc(c.v.name)} × ${Number(c.o.quantity)}</span><b>FREE</b></div>${online?'<div class="inline-note">Free items are available with online payment only, so Cash on Delivery is not offered for this order. Remove the free item from your basket to pay by Cash on Delivery.</div>':'<div class="msg err">Online payment is not available right now, so this free item cannot be ordered. Remove it from your basket to pay by Cash on Delivery.</div>'}`;if(!online){const b=$('placeOrderBtn');if(b)b.disabled=true;}}
function payStatusLabel(st){return ({pending:'awaiting payment',failed:'payment not completed',authorized:'payment being confirmed',paid:'paid',partially_refunded:'partly refunded',refunded:'refunded'})[st]||st;}
// Online payment: the confirmation screen is shown only after the server verified the payment. If the payment cannot
// start, fails or is closed, the server cancels the unpaid attempt and the basket comes back (nothing was charged).
async function restoreBasketAfterPayment(msg){cartLoadedFor=null;try{await loadCustomerCart(false);}catch(e){}try{await loadCustomerExtras();}catch(e){}renderCart();renderGrid();renderCartCount();if(msg)notify(msg);}
function payTarget(id,isGroup){return isGroup?{group_id:id}:{order_id:id};}
async function abandonOnlinePayment(orderId,isGroup){const r=await supabase.functions.invoke('payment-ops',{body:{action:'abandon',...payTarget(orderId,isGroup)}});let d=r.data;if(r.error){try{d=await r.error.context.json();}catch(e){d=null;}}return d||{};}
async function payOnline(orderId,orderNumber,confirm,isGroup=false){
 const setStatus=t=>{const el=$('confirmPayLabel');if(el)el.textContent=t;};
 const showDone=(label)=>{if(confirm){if(confirm.group)showGroupConfirmation(confirm.group,'ONLINE_PENDING');else showConfirmation(confirm.number,'ONLINE_PENDING',0,confirm.total,confirm.delivery);}setStatus(label);};
 const res=await supabase.functions.invoke('payment-ops',{body:{action:'start',...payTarget(orderId,isGroup)}});let data=res.data,error=res.error;if(error){try{data=await error.context.json();}catch(e){data=null;}}
 if(error||!data?.success){if(data?.restored){await restoreBasketAfterPayment(data.error);return;}const a=confirm?await abandonOnlinePayment(orderId,isGroup):{};if(a.cancelled){await restoreBasketAfterPayment((data?.error||'Online payment could not be started.')+' Nothing was charged and your items are back in your basket.');return;}setStatus('Waiting for online payment');notify(data?.error||'Could not start the online payment. You can pay from My orders.');return;}
 if(data.already_paid){setStatus('Paid online');notify('This order is already paid. Thank you!');return;}
 let Rzp;try{Rzp=await loadRazorpayCheckout();}catch(e){setStatus('Waiting for online payment');notify(e.message+' You can pay from My orders.');return;}
 await new Promise(resolve=>{
  const rzp=new Rzp({key:data.key_id,order_id:data.razorpay_order_id,amount:data.amount,currency:data.currency||'INR',name:'TaajaMandi',description:'Order '+(data.order_number||orderNumber),
   prefill:{name:profile?.full_name||'',contact:profile?.phone||'',email:session?.user?.email||''},theme:{color:'#1B6B3C'},
   handler:async resp=>{setStatus('Confirming payment…');const {data:v,error:ve}=await supabase.functions.invoke('payment-ops',{body:{action:'verify',...payTarget(orderId,isGroup),razorpay_order_id:resp.razorpay_order_id,razorpay_payment_id:resp.razorpay_payment_id,razorpay_signature:resp.razorpay_signature}});
    if(!ve&&v?.paid){showDone('Paid online');notify('Payment received. Thank you!');}else{showDone('Payment being confirmed');notify(v?.error||'We are confirming your payment with Razorpay. Your order will update automatically.');}resolve();},
   modal:{ondismiss:async()=>{if(confirm){const a=await abandonOnlinePayment(orderId,isGroup);if(a.cancelled){await restoreBasketAfterPayment('Payment not completed. Nothing was charged and your items are back in your basket.');resolve();return;}if(a.paid){showDone('Paid online');notify('Payment received. Thank you!');resolve();return;}showDone('Payment being confirmed');notify(a.error||'We are confirming your payment with Razorpay. Your order will update automatically.');resolve();return;}setStatus('Waiting for online payment');notify('Payment not completed. You can pay from My orders.');resolve();}}});
  if(typeof rzp.on==='function')rzp.on('payment.failed',()=>setStatus('Payment failed. You can try again from My orders.'));
  rzp.open();
 });
}
// ---- Coupons (launch build 21 Nov 2026). The preview comes from the server (check_coupon); the order applies the
// coupon again on the server and refuses a total that differs from the one shown here.
let couponState={code:null,discount:0};
function couponTotal(total){return Math.max(0,Number(total||0)-(couponState.code?Number(couponState.discount||0):0));}
function couponBoxHtml(){return '<div class="form-field coupon-box"><label for="ckCoupon">Coupon (optional)</label><div class="coupon-row"><input id="ckCoupon" maxlength="30" autocomplete="off" autocapitalize="characters" placeholder="Enter coupon code"><button class="small-btn" type="button" id="couponApplyBtn" onclick="applyCoupon()">Apply</button></div><div id="couponMsg" aria-live="polite"></div></div>';}
function renderCouponMsg(text,ok){const el=$('couponMsg');if(!el)return;el.innerHTML=text?`<div class="msg ${ok?'ok':'err'}">${esc(text)}${couponState.code?' <button class="small-btn" type="button" onclick="removeCoupon()">Remove</button>':''}</div>`:'';}
async function applyCoupon(){
 const code=($('ckCoupon')?.value||'').trim().toUpperCase();
 if(!code){renderCouponMsg('Enter a coupon code.',false);return;}
 const btn=$('couponApplyBtn');if(btn)btn.disabled=true;
 const {data,error}=await supabase.rpc('check_coupon',{p_code:code});
 if(btn)btn.disabled=false;
 if(error||!data){couponState={code:null,discount:0};renderCouponMsg('Could not check this coupon. Please try again.',false);}
 else if(!data.valid){couponState={code:null,discount:0};renderCouponMsg(data.message||'This coupon cannot be used.',false);}
 else{couponState={code:data.code,discount:Number(data.discount_paise||0)};renderCouponMsg(data.message,true);}
 onZoneChange();
}
function removeCoupon(){couponState={code:null,discount:0};const i=$('ckCoupon');if(i)i.value='';renderCouponMsg('',true);onZoneChange();}
async function placeOrder(){
 const payMethod=selectedPayMethod();
 const name=$('ckName').value.trim(),phone=$('ckPhone').value.trim(),addr=$('ckAddr').value.trim(),zoneId=$('ckZone').value,z=zones.find(x=>x.id===zoneId);
 if(!name||!/^\d{10}$/.test(phone)||!addr||!z){notify('Please enter recipient name, valid 10-digit phone, street address and delivery area.');return;}
 const pricing=cartPricing(z);if(pricing.payable<Number(z.minimum_order_paise||0)){notify('Your basket is below the minimum order for this delivery area.');return;}
 if(!validateTaajaGps()){notify('Please share your GPS location. Orders are available only inside our delivery area.');return;}
 const mixed=checkoutState.mixed,deliveryType=mixed?'group':selectedDeliveryType(),deliveryDate=mixed?($('ckAdvanceDate')?.value||''):($('ckDeliveryDate')?.value||''),bookingError=checkoutDateError();if(bookingError){notify(bookingError);return;}
 const btn=$('placeOrderBtn');checkoutState.placing=true;btn.disabled=true;btn.textContent='Placing order…';
 let createdAddressId=null;
 try{
  const {data:profileRow,error:profileError}=await supabase.from('profiles').update({full_name:name,phone,updated_at:new Date().toISOString()}).eq('id',session.user.id).select('id').maybeSingle();if(profileError)throw new Error('Could not save your profile details: '+profileError.message);if(!profileRow)throw new Error('Your profile record was not updated. Please sign out and sign in again or contact support.');
  const lat=$('ckLatitude').value?Number($('ckLatitude').value):null, lng=$('ckLongitude').value?Number($('ckLongitude').value):null;
  const address={user_id:session.user.id,label:'Home',recipient_name:name,phone,address_line1:addr,landmark:$('ckLandmark').value.trim()||null,area:z.name,city:'Hyderabad',state:'Telangana',pincode:'',latitude:lat,longitude:lng,delivery_instructions:$('ckNote').value.trim()||null,is_default:true};
  const {data:addrData,error:addrError}=await supabase.from('addresses').insert(address).select('id').single();if(addrError)throw addrError;createdAddressId=addrData.id;
  if(mixed){
   const {data,error}=await supabase.functions.invoke('create-order',{body:{mode:'group',idempotency_key:checkoutState.key,address_id:addrData.id,delivery_zone_id:z.id,payment_method:payMethod,customer_note:$('ckNote').value.trim()||null,instant_slot_id:$('ckSlotInstant')?.value||null,advance_slot_id:$('ckSlotAdvance')?.value||null,advance_date:deliveryDate,expected_total_paise:pricing.total}});
   let d=data;if(error){try{d=await error.context.json();}catch(e){d=null;}}
   if(!d?.success||!d?.group)throw new Error(d?.error||'Order could not be placed.');
   createdAddressId=null;const g=d.group;cart={};if(typeof cartFreeOfferId!=='undefined')cartFreeOfferId=null;clearGuestCart();closeCheckout();renderCart();renderGrid();renderCartCount();checkoutState.placing=false;
   if(payMethod==='online'){notify('Opening secure Razorpay payment…');payOnline(g.group_id,g.reference,{number:g.reference,total:g.total_paise,group:g},true);}else showGroupConfirmation(g,'COD');
   loadCustomerExtras().catch(()=>{});return;
  }
  const slotId=$('ckSlot').value||null;
  const {data,error}=await supabase.functions.invoke('create-order',{body:{address_id:addrData.id,delivery_zone_id:z.id,delivery_slot_id:slotId,payment_method:payMethod,customer_note:$('ckNote').value.trim()||null,delivery_type:deliveryType,requested_delivery_date:deliveryDate,latitude:lat,longitude:lng,expected_total_paise:couponTotal(pricing.total),coupon_code:couponState.code||null}});
  if(error)throw error;if(!data?.success||!data?.order)throw new Error(data?.error||'Order could not be placed.');
  createdAddressId=null;const order=data.order;cart={};if(typeof cartFreeOfferId!=='undefined')cartFreeOfferId=null;clearGuestCart();closeCheckout();renderCart();renderGrid();renderCartCount();checkoutState.placing=false;const confDelivery={date:order.delivery_date||order.requested_delivery_date||deliveryDate,type:order.delivery_type||deliveryType,discount:order.discount_paise,free:order.free_items,feeWaived:order.delivery_fee_waived};if(payMethod==='online'){notify('Opening secure Razorpay payment…');payOnline(order.order_id,order.order_number,{number:order.order_number||order.order_id,total:order.total_paise,delivery:confDelivery});}else showConfirmation(order.order_number||order.order_id,'COD',0,order.total_paise,confDelivery);loadCustomerExtras().catch(()=>{});
 }catch(e){console.error(e);if(createdAddressId){const {error:cleanupError}=await supabase.from('addresses').delete().eq('id',createdAddressId).eq('user_id',session.user.id);if(cleanupError)console.error('Could not remove unused checkout address',cleanupError);}notify(e.message||'Could not place order. Your basket has been kept.');checkoutState.placing=false;btn.textContent=payButtonLabel();updatePlaceOrderState();}
}
function showConfirmation(orderId,pay,statusIdx,totalPaise,delivery={}){$('confirmBody').innerHTML=`<div class="confirm-head"><span class="confirm-mark">${ic('check')}</span><h2>Order received</h2><p class="muted">Order ${esc(orderId)} · <span id="confirmPayLabel">${pay==='ONLINE_PENDING'?'Waiting for online payment':pay==='ONLINE'?'Paid online':'Cash on delivery'}</span></p><h2>${fmt(rupees(totalPaise))}</h2>${delivery.discount?`<p class="muted">Includes ${fmt(rupees(delivery.discount))} offer savings</p>`:''}${delivery.feeWaived?'<p class="muted">Free delivery with your membership</p>':''}${(delivery.free||[]).length?`<p class="muted">${ic('gift')} ${delivery.free.length} free item${delivery.free.length===1?'':'s'} added to your order</p>`:''}</div>${delivery.date?`<div class="delivery-date-display" id="confirmDeliveryDate">Requested delivery date<br><b>${esc(taajaFormatDate(delivery.date)||delivery.date)}</b> · ${taajaDeliveryTypeLabel(delivery.type)}</div>`:''}<p class="muted">Your order has been saved. Our store team will confirm it and prepare your items.</p><button class="primary-btn" onclick="closeConfirmation();openOrders()">View my orders</button><button class="ghost-btn" onclick="closeConfirmation()">Continue shopping</button>`;$('confirmOverlay').classList.add('open');}
function showGroupConfirmation(g,pay){const orders=g.orders||[];$('confirmBody').innerHTML=`<div class="confirm-head"><span class="confirm-mark">${ic('check')}</span><h2>Order received</h2><p class="muted">Checkout ${esc(g.reference)} · <span id="confirmPayLabel">${pay==='ONLINE_PENDING'?'Waiting for online payment':pay==='ONLINE'?'Paid online':'Cash on delivery'}</span></p><h2>${fmt(rupees(g.total_paise))}</h2>${Number(g.delivery_fee_paise)>0?`<p class="muted">Includes one delivery fee of ${fmt(rupees(g.delivery_fee_paise))}</p>`:'<p class="muted">Free delivery</p>'}</div><div class="confirm-groups" id="confirmGroups">${orders.map(o=>`<div class="ck-group" data-group="${o.delivery_type==='same_day'?'instant':'advance'}"><div class="cart-group-head"><b>${o.delivery_type==='same_day'?'Instant delivery':'Advance booking'}</b><span>${esc(taajaFormatDate(o.delivery_date)||o.delivery_date||'')}</span><span class="cart-group-sub">${fmt(rupees(o.total_paise))}</span></div><div class="muted small">Order ${esc(o.order_number||'')}</div></div>`).join('')}</div><p class="muted">Each delivery is tracked separately in My orders.</p><button class="primary-btn" onclick="closeConfirmation();openOrders()">View my orders</button><button class="ghost-btn" onclick="closeConfirmation()">Continue shopping</button>`;$('confirmOverlay').classList.add('open');}
function closeConfirmation(){$('confirmOverlay').classList.remove('open');}

async function openOrders(){if(!session?.user){openAuth();return;}$('ordersBody').innerHTML='<div class="empty">Loading your orders…</div>';$('ordersOverlay').classList.add('open');const {data:orders,error}=await supabase.from('orders').select('id,order_number,status,payment_method,payment_status,subtotal_paise,delivery_fee_paise,discount_paise,coupon_code,total_paise,placed_at,delivery_date,delivery_type,checkout_group_id').eq('user_id',session.user.id).order('placed_at',{ascending:false}).limit(30);if(error){$('ordersBody').innerHTML=`<div class="msg err">${esc(error.message)}</div>`;return;}if(!orders?.length){$('ordersBody').innerHTML='<div class="empty">You have not placed any orders yet.</div>';return;}const ids=orders.map(o=>o.id),gids=[...new Set(orders.map(o=>o.checkout_group_id).filter(Boolean))],{data:items}=await supabase.from('order_items').select('order_id,product_name,variant_name,quantity,line_total_paise,fulfilment_status').in('order_id',ids);const {data:groups}=gids.length?await supabase.from('checkout_groups').select('id,reference,total_paise,payment_status').in('id',gids):{data:[]};const gOf=id=>(groups||[]).find(g=>g.id===id);const payShown=new Set();$('ordersBody').innerHTML=orders.map(o=>`<div class="admin-card"><div class="section-head"><b>${esc(o.order_number)}</b><span class="badge-status">${esc(o.status.replaceAll('_',' '))}</span></div><div class="muted">${new Date(o.placed_at).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'})} · ${o.payment_method==='razorpay'?'Online · '+esc(payStatusLabel(o.payment_status)):'Cash on delivery'}</div>${o.checkout_group_id&&gOf(o.checkout_group_id)?`<div class="muted small group-ref">Part of checkout ${esc(gOf(o.checkout_group_id).reference)} · paid together (${fmt(rupees(gOf(o.checkout_group_id).total_paise))})</div>`:''}${o.payment_method==='razorpay'&&o.status==='pending'&&['pending','failed'].includes(o.payment_status)?(o.checkout_group_id?(payShown.has(o.checkout_group_id)||!gOf(o.checkout_group_id)?'':(payShown.add(o.checkout_group_id),`<div class="admin-actions"><button class="primary-btn small-btn pay-now-btn" type="button" onclick="closeOrders();payOnline('${esc(o.checkout_group_id)}','${esc(gOf(o.checkout_group_id).reference)}',null,true)">Pay now for this checkout</button></div>`)):`<div class="admin-actions"><button class="primary-btn small-btn pay-now-btn" type="button" onclick="closeOrders();payOnline('${esc(o.id)}','${esc(o.order_number)}')">Pay now</button></div>`):''}${o.delivery_date?`<div class="muted">Delivery: <b>${esc(taajaFormatDate(o.delivery_date)||o.delivery_date)}</b> · ${taajaDeliveryTypeLabel(o.delivery_type)}</div>`:''}<div style="margin:.6rem 0">${(items||[]).filter(i=>i.order_id===o.id).map(i=>`<div class="sum-row"><span>${esc(i.product_name)} · ${esc(i.variant_name)} × ${i.quantity}${i.fulfilment_status==='awaiting_procurement'?' <span class="badge badge-off">Being sourced</span>':i.fulfilment_status==='allocated'?' <span class="badge badge-nextday">Stock reserved</span>':''}</span><span>${Number(i.line_total_paise)===0?'FREE':fmt(rupees(i.line_total_paise))}</span></div>`).join('')}</div>${orderSummaryRows(o)}<div class="sum-row total"><span>Total</span><b>${fmt(rupees(o.total_paise))}</b></div></div>`).join('');}
// My orders: show how the total was reached (delivery fee, offer savings, coupon) so items and total always add up.
function orderSummaryRows(o){const rows=[];if(Number(o.delivery_fee_paise)>0)rows.push(`<div class="sum-row"><span>Delivery</span><span>${fmt(rupees(o.delivery_fee_paise))}</span></div>`);if(Number(o.discount_paise)>0)rows.push(`<div class="sum-row"><span>${o.coupon_code?'Discount (coupon '+esc(o.coupon_code)+')':'Offer savings'}</span><span>−${fmt(rupees(o.discount_paise))}</span></div>`);return rows.join('');}
function closeOrders(){$('ordersOverlay').classList.remove('open');}

async function openDeliveries(){if(!roles.includes('delivery_staff'))return;$('deliveryBody').innerHTML='<div class="empty">Loading assigned deliveries…</div>';$('deliveryOverlay').classList.add('open');const {data,error}=await supabase.functions.invoke('my-deliveries');if(error||!data){$('deliveryBody').innerHTML='<div class="msg err">Could not load deliveries. Please try again.</div>';return;}if(!data.deliveries?.length){$('deliveryBody').innerHTML='<div class="empty">No active deliveries assigned to you.</div>';return;}$('deliveryBody').innerHTML=data.deliveries.map(d=>{const o=d.order,a=o.delivery_address_snapshot||{};return `<div class="admin-card"><div class="section-head"><b>${esc(o.order_number)}</b><span class="badge-status">${esc(d.assignment.status)}</span></div><p><b>${esc(a.recipient_name||'Customer')}</b><br>${esc(a.phone||'')}<br>${esc([a.address_line1,a.address_line2,a.landmark,a.area,a.city,a.pincode].filter(Boolean).join(', '))}</p><div>${d.items.map(i=>`<div class="sum-row"><span>${esc(i.product_name)} · ${esc(i.variant_name)} × ${i.quantity}</span></div>`).join('')}</div><div class="sum-row total"><span>${o.payment_method==='cod'?'COD collect':'Order total'}</span><b>${fmt(rupees(o.total_paise))}</b></div><div class="admin-actions">${d.assignment.status==='assigned'?`<button class="small-btn" onclick="deliveryAction('${d.assignment.id}','accepted')">Accept</button>`:''}${d.assignment.status==='accepted'?`<button class="small-btn" onclick="deliveryAction('${d.assignment.id}','picked_up')">Picked up</button>`:''}${d.assignment.status==='picked_up'?`<button class="small-btn" onclick="deliveryAction('${d.assignment.id}','delivered')">Mark delivered</button><button class="small-btn danger" onclick="deliveryAction('${d.assignment.id}','failed')">Failed</button>`:''}</div></div>`;}).join('');}
async function deliveryAction(id,status){const note=status==='failed'?prompt('Reason for failed delivery (required):')||'Delivery failed':prompt('Optional delivery note:')||'';if(status==='failed'&&!note.trim())return;const {data,error}=await supabase.functions.invoke('delivery-update',{body:{assignment_id:id,status,note}});if(error||!data?.success){notify(data?.error||error?.message||'Update failed');return;}await openDeliveries();}
function closeDeliveries(){$('deliveryOverlay').classList.remove('open');}

// Header serviceability indicator (launch build 21 Nov 2026). The state comes ONLY from the existing GPS boundary
// check (taajaInsideBoundary via requestGps); a city name never makes a location "serviceable".
let headerAddress=null,homeServiceState={state:'idle'};
function headerLocationText(state){
 const addr=headerAddress?` · ${headerAddress}`:'';
 switch(state){
  case 'ok':return {title:'Serviceable at Hyderabad',sub:'We deliver to your location'+addr};
  case 'outside':return {title:'Not serviceable here yet',sub:'Outside our delivery area · coming soon'};
  case 'checking':return {title:'Serviceable at Hyderabad',sub:'Checking your location…'};
  case 'denied':return {title:'Serviceable at Hyderabad',sub:'Location blocked · allow access to check'};
  case 'error':return {title:'Serviceable at Hyderabad',sub:"Couldn't get your location · tap to retry"};
  default:return {title:'Serviceable at Hyderabad',sub:headerAddress?`${headerAddress} · tap to check delivery`:'Tap to check your location'};
 }
}
function renderHeaderLocation(){const b=$('localityBtn');if(!b)return;const st=homeServiceState.state,t=headerLocationText(st);b.dataset.state=st;$('locTitle').textContent=t.title;$('locSub').textContent=t.sub;b.title=homeServiceState.msg||t.sub;b.setAttribute('aria-label',`Delivery location: ${t.title}. ${t.sub}`);}
async function refreshHeaderAddress(){headerAddress=null;if(session?.user){try{const {data}=await supabase.from('addresses').select('label,address_line1,area').eq('user_id',session.user.id).order('is_default',{ascending:false}).order('created_at',{ascending:false}).limit(1);const a=data?.[0];if(a)headerAddress=[a.label||'Home',a.area||a.address_line1].filter(Boolean).join(': ');}catch(e){/* header keeps the generic text */}}renderHeaderLocation();}
function renderHomeService(r){const t=gpsResultText(r);homeServiceState={state:t.state,msg:t.msg};renderHeaderLocation();}
async function checkHomeServiceability(){const btn=$('localityBtn');if(btn)btn.disabled=true;homeServiceState={state:'checking',msg:'Please allow location access when your browser asks.'};renderHeaderLocation();const r=await requestGps();if(btn)btn.disabled=false;renderHomeService(r);}
async function autoCheckServiceability(){try{if(!navigator.permissions?.query||!navigator.geolocation)return;const p=await navigator.permissions.query({name:'geolocation'});if(p.state==='granted')await checkHomeServiceability();else if(p.state==='denied')renderHomeService({status:'denied'});}catch(e){console.warn('Location permission check unavailable',e);}}

window.TAAJA_STORE_READY = true;
