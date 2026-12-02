// TaajaMandi storefront — event wiring and start-up. Loaded last.
// Starts only when store.js ran to the end (it stops at the environment guard on a host that is not allowed).
'use strict';

if (window.TAAJA_STORE_READY !== true) throw new Error('TaajaMandi did not start: store.js stopped or failed to load.');

// Wire the original prototype controls and expose functions to its inline UI actions.
Object.assign(window,{hideSplash,splashError,setCategory,submitNewPassword,revokeStaff,setVariantAvailability,openMembership,closeMembership,joinMembership,cancelMembership,openSupport,closeSupport,submitSupport,toggleFavourite,reorder,showBanner,openBanner,openProductDetails,closeProductDetails,sendBargainRequest,openCart,closeCart,openAuth,closeAuth,openAccountPanel,signOut,setAuthMode,setAuthMethod,submitAuth,resendPhoneOtp,captureCheckoutLocation,changeQty,openWeightPopup,selectVariant,confirmWeightAdd,closeWeightPopup,openCheckout,closeCheckout,onZoneChange,placeOrder,closeConfirmation,openOrders,closeOrders,openAdmin,closeAdmin,loadAdminTab,editProduct,cancelEditProduct,saveProduct,addProductVariant,addCategory,toggleProduct,uploadProductImage,adjustStock,updateOrderStatus,inviteStaff,assignDelivery,openDeliveries,closeDeliveries,deliveryAction,saveStoreSettings,addZone,toggleZone,saveDeliverySlot,editDeliverySlot,resetSlotForm,toggleDeliverySlot,selectDetailVariant,changeDetailPacks,addDetailToBasket,openBargain,closeBargain,onBargainKg,updateBargainSummary,onDeliveryTypeChange,onDeliveryDateChange,checkHomeServiceability,openMyBargains,closeMyBargains,respondBargain,adminBargainAction});
Object.defineProperty(window,'adminBargainFilter',{get:()=>adminBargainFilter,set:v=>{adminBargainFilter=v;}});
$('localityBtn').addEventListener('click',checkHomeServiceability);
$('bargainOverlay').addEventListener('click',e=>{if(e.target.id==='bargainOverlay')closeBargain();});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('bargainOverlay').classList.contains('open'))closeBargain();});
$('categories').addEventListener('click',e=>{const b=e.target.closest('[data-cat]');if(!b)return;setCategory(b.dataset.cat);});
$('catMore')?.addEventListener('click',e=>{const b=e.target.closest('[data-cat]');if(!b)return;setCategory(b.dataset.cat);});
window.addEventListener('popstate',()=>{if(location.pathname.replace(/[/]+$/,'')==='/account'){if(session)showProfile({push:false});else setCategory('all',{push:false});return;}setCategory(categoryFromPath(location.pathname)||'all',{push:false});});
{const initialCat=categoryFromPath(location.pathname);if(initialCat){activeCat=initialCat;applyCategoryMeta();showView('category');}}
$('searchInput').addEventListener('input',e=>{searchTerm=e.target.value;renderGrid();});
$('cartBtn').addEventListener('click',openCart);$('closeCart').addEventListener('click',closeCart);$('closeCheckout').addEventListener('click',closeCheckout);$('browseBtn')?.addEventListener('click',()=>$('catalogue').scrollIntoView({behavior:'smooth'}));
$('weightOverlay').addEventListener('click',e=>{if(e.target.id==='weightOverlay')closeWeightPopup();});$('productDetailOverlay').addEventListener('click',e=>{if(e.target.id==='productDetailOverlay')closeProductDetails();});$('authOverlay').addEventListener('click',e=>{if(e.target.id==='authOverlay')closeAuth();});
$('acctBtn').addEventListener('click',()=>session?openAccountPanel():openAuth());
document.querySelectorAll('.overlay').forEach(o=>o.addEventListener('click',e=>{if(e.target===o)o.classList.remove('open');}));

async function boot(){
 setTimeout(()=>{const l=$('catalogueLoading');if(l&&$('productGrid').getAttribute('aria-busy')==='true')l.textContent='Still loading — the store connection is slow right now. Please wait a moment…';},6000);
 setTimeout(()=>splashError('This is taking longer than usual. Check your internet connection, then try again.'),10000); // never an endless spinner; the catalogue still replaces this if it arrives
 autoCheckServiceability();
 // Performance (2 Dec 2026): zones and the saved session load at the same time as the catalogue (they do not need it);
 // the basket still waits for the catalogue, because it is checked against current sizes and prices.
 const zonesP=loadZones().catch(e=>console.warn('Delivery areas could not load',e));
 const sessionP=supabase.auth.getSession();
 await loadCatalogue();await zonesP;restoreGuestCart();
 try{await loadExtras();}catch(e){console.warn('Offers and membership could not load',e);}
 const {data:{session:initialSession}}=await sessionP;session=initialSession;
 if(session){await loadIdentity();try{await loadCustomerCart(true);}catch(e){console.warn('Cart load',e);}}
 refreshHeaderAddress();
 renderAcctBtn();renderCart();renderCartCount();
 if(location.pathname.replace(/[/]+$/,'')==='/account'){if(session)showProfile({push:false});else{history.replaceState?.(null,'','/'+location.search);openAuth();}}
 loadCustomerExtras().catch(e=>console.warn('Account extras',e));
 if(authUrlParams.get('error_code')||authUrlParams.get('error_description')){clearAuthUrl();notify(authUrlParams.get('error_code')==='otp_expired'?'This email link is invalid or has expired. Request a new one from Sign in > Forgot password?':'This email link could not be used. Please request a new one.');}
 else if(passwordRecoveryPending&&session)openPasswordRecovery();
 // Basket safety: a token refresh changes nothing about the basket or identity, so it never reloads or rewrites
 // them. Sign-in events load the basket once per account (loadCustomerCart is serialised and idempotent).
 supabase.auth.onAuthStateChange(async(_event,newSession)=>{const prevUser=session?.user?.id||null;session=newSession;if(_event==='TOKEN_REFRESHED'&&prevUser&&prevUser===newSession?.user?.id)return;loadCustomerExtras().catch(()=>{});if(session){if(prevUser&&prevUser!==session.user.id)resetCustomerCart();await loadIdentity();if(prevUser!==session.user.id)refreshHeaderAddress();try{await loadCustomerCart(true);}catch(e){console.warn(e);}}else if(_event==='SIGNED_OUT'){profile=null;roles=[];renderAcctBtn();resetCustomerCart();refreshHeaderAddress();renderGrid();renderCart();renderCartCount();}});
}
boot().catch(e=>{console.error(e);splashError("We couldn't connect to the store. Check your internet connection and try again.");$('productGrid').removeAttribute('aria-busy');$('productGrid').innerHTML='<div class="empty" style="grid-column:1/-1">Could not connect to the store catalogue. <button type="button" class="ghost-btn" onclick="location.reload()">Try again</button></div>';});
// PWA foundation: register the minimal service worker (navigations only; never caches prices, baskets or orders).
if('serviceWorker' in navigator&&location.protocol==='https:'){window.addEventListener('load',()=>{navigator.serviceWorker.register('/sw.js').catch(e=>console.warn('Service worker not registered',e));});}
