import { createClient } from "npm:@supabase/supabase-js@2";
const corsHeaders = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
function getKey(jsonName:string,legacyName:string):string{const raw=Deno.env.get(jsonName);if(raw){try{const p=JSON.parse(raw);if(p.default)return p.default;}catch{}}const v=Deno.env.get(legacyName);if(!v)throw new Error("Server configuration is incomplete");return v;}
function reply(body:unknown,status=200){return new Response(JSON.stringify(body),{status,headers:{...corsHeaders,"Content-Type":"application/json"}});}

const uuid=(v:unknown)=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:corsHeaders});
 if(req.method!=="POST")return reply({error:"Method not allowed"},405);
 const authorization=req.headers.get("Authorization");if(!authorization?.startsWith("Bearer "))return reply({error:"Sign in required"},401);
 try{
  const url=Deno.env.get("SUPABASE_URL");if(!url)throw new Error("Missing URL");
  const pub=getKey("SUPABASE_PUBLISHABLE_KEYS","SUPABASE_ANON_KEY"),secret=getKey("SUPABASE_SECRET_KEYS","SUPABASE_SERVICE_ROLE_KEY");
  const userClient=createClient(url,pub,{global:{headers:{Authorization:authorization}},auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error:authError}=await userClient.auth.getUser();if(authError||!user)return reply({error:"Invalid session"},401);
  const admin=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:roleRows,error:roleError}=await admin.from("user_roles").select("role").eq("user_id",user.id);if(roleError)throw roleError;
  const roles=(roleRows||[]).map((r:{role:string})=>r.role),isAdmin=roles.includes("admin")||roles.includes("manager");
  // 3 Dec 2026: a Zone Admin (public.zone_admins, one per zone) may only update their own zone's orders and request
  // price changes. The database functions check the zone again, so this is not the only safeguard.
  let zoneIds:string[]=[];
  if(!isAdmin){const {data:za,error:zaError}=await admin.from("zone_admins").select("zone_id").eq("user_id",user.id);if(zaError)throw zaError;zoneIds=(za||[]).map((z:{zone_id:string})=>z.zone_id);if(!zoneIds.length)return reply({error:"You do not have permission"},403);}
  const body=await req.json();
  const knownError=(e:{code?:string,message?:string},fallback:string)=>reply({error:["22023","42501","P0002"].includes(e.code??"")?e.message:fallback},e.code==="42501"?403:409);
  if(!isAdmin){
   if(body.action==="order_status"){
    if(!uuid(body.order_id)||typeof body.status!=="string")return reply({error:"Invalid order update"},400);
    const {data:o,error:oError}=await admin.from("orders").select("delivery_zone_id").eq("id",body.order_id).maybeSingle();if(oError)throw oError;
    if(!o||!zoneIds.includes(o.delivery_zone_id))return reply({error:"This order is not in your zone"},403);
    const {data,error}=await admin.rpc("admin_update_order_status",{p_actor_id:user.id,p_order_id:body.order_id,p_status:body.status,p_reason:typeof body.reason==="string"?body.reason.slice(0,500):null});
    if(error)return knownError(error,"Order status could not be updated");
    return reply({success:true,result:data});
   }
   if(body.action==="submit_price_change"){
    if(!uuid(body.zone_id)||!zoneIds.includes(body.zone_id))return reply({error:"Choose your own zone"},403);
    if(!uuid(body.variant_id)||!Number.isInteger(body.new_price_paise)||body.new_price_paise<=0||body.new_price_paise>10000000)return reply({error:"Enter a valid new price"},400);
    const {data,error}=await admin.rpc("zone_submit_price_change",{p_actor_id:user.id,p_zone_id:body.zone_id,p_variant_id:body.variant_id,p_new_price_paise:body.new_price_paise,p_reason:typeof body.reason==="string"?body.reason.slice(0,500):""});
    if(error)return knownError(error,"The price change could not be submitted");
    return reply({success:true,result:data});
   }
   return reply({error:"Zone Admins can only update their own zone's orders and request price changes"},403);
  }
  // Super Admin only (role admin): assign or remove Zone Admins and approve price changes. Managers cannot.
  if(["assign_zone_admin","remove_zone_admin","list_zone_admins","decide_price_change","merge_delivery_zones"].includes(body.action)&&!roles.includes("admin"))return reply({error:"Only a Super Admin can do this"},403);
  if(body.action==="merge_delivery_zones"){
   // 4 Dec 2026: one delivery zone with several areas. Combines the switched-on zones into the chosen one (others are
   // switched off, never deleted); refuses if fees, slots or Zone Admins would change silently. Audited in the database.
   const name=typeof body.name==="string"?body.name.trim().slice(0,80):"";
   if(!uuid(body.zone_id))return reply({error:"Choose the zone to keep"},400);
   const {data,error}=await admin.rpc("admin_merge_delivery_zones",{p_actor_id:user.id,p_target_zone_id:body.zone_id,p_name:name||null});
   if(error)return knownError(error,"The zones could not be combined");
   return reply({success:true,result:data});
  }
  if(body.action==="assign_zone_admin"){
   const email=typeof body.email==="string"?body.email.trim().toLowerCase():"";
   if(!uuid(body.zone_id)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return reply({error:"Choose a zone and enter the person's email"},400);
   const {data:person,error:lookupError}=await admin.from("profiles").select("id").eq("email",email).maybeSingle();if(lookupError)throw lookupError;
   if(!person?.id)return reply({error:"No account uses this email. Ask the person to sign up first."},404);
   const {data,error}=await admin.rpc("admin_assign_zone_admin",{p_actor_id:user.id,p_zone_id:body.zone_id,p_user_id:person.id});
   if(error)return knownError(error,"The Zone Admin could not be assigned");
   return reply({success:true,result:data});
  }
  if(body.action==="remove_zone_admin"){
   if(!uuid(body.zone_id))return reply({error:"Choose a zone"},400);
   const {data,error}=await admin.rpc("admin_remove_zone_admin",{p_actor_id:user.id,p_zone_id:body.zone_id,p_reason:typeof body.reason==="string"?body.reason.slice(0,500):null});
   if(error)return knownError(error,"The Zone Admin could not be removed");
   return reply({success:true,result:data});
  }
  if(body.action==="list_zone_admins"){
   const {data:rows,error}=await admin.from("zone_admins").select("zone_id,user_id,assigned_at");if(error)throw error;
   const ids=[...new Set((rows||[]).map((r:{user_id:string})=>r.user_id))];
   const {data:people,error:peopleError}=ids.length?await admin.from("profiles").select("id,full_name,email").in("id",ids):{data:[],error:null};if(peopleError)throw peopleError;
   return reply({zone_admins:(rows||[]).map((r:{zone_id:string,user_id:string,assigned_at:string})=>{const p=(people||[]).find((x:{id:string})=>x.id===r.user_id);return {...r,name:p?.full_name||null,email:p?.email||null};})});
  }
  if(body.action==="decide_price_change"){
   if(!uuid(body.request_id)||typeof body.approve!=="boolean")return reply({error:"Choose a request and a decision"},400);
   const {data,error}=await admin.rpc("admin_decide_price_change",{p_actor_id:user.id,p_request_id:body.request_id,p_approve:body.approve,p_note:typeof body.note==="string"?body.note.slice(0,500):null});
   if(error)return knownError(error,"The decision could not be saved");
   return reply({success:true,result:data});
  }
  if(body.action==="inventory_adjust"){
   if(!uuid(body.variant_id)||typeof body.delta!=="number"||!Number.isFinite(body.delta)||body.delta===0||Math.abs(body.delta)>100000)return reply({error:"Enter a valid stock adjustment"},400);
   const {data,error}=await admin.rpc("admin_adjust_inventory",{p_actor_id:user.id,p_variant_id:body.variant_id,p_delta:body.delta,p_notes:typeof body.notes==="string"?body.notes.slice(0,500):null});
   if(error)return reply({error:error.message.includes("reserved")?error.message:"Stock adjustment could not be completed"},409);
   return reply({success:true,inventory:data});
  }
  if(body.action==="receive_purchase_order"){
   // Overnight build: admin/manager; receiving (partial allowed) updates stock, supplier price and PO status in one audited transaction.
   if(!uuid(body.purchase_order_id)||!Array.isArray(body.lines)||!body.lines.length||body.lines.length>200||!body.lines.every((l:{item_id?:unknown,quantity?:unknown})=>uuid(l?.item_id)&&typeof l?.quantity==="number"&&Number.isFinite(l.quantity)&&l.quantity>0))return reply({error:"Enter the quantities you received"},400);
   const {data,error}=await admin.rpc("admin_receive_purchase_order",{p_actor_id:user.id,p_po_id:body.purchase_order_id,p_lines:body.lines.map((l:{item_id:string,quantity:number})=>({item_id:l.item_id,quantity:l.quantity}))});
   if(error)return reply({error:["22023","42501","P0002"].includes(error.code??"")?error.message:"Goods could not be received"},error.code==="42501"?403:409);
   return reply({success:true,result:data});
  }
  if(body.action==="allocate_bookings"){
   // 1 Dec 2026: gives available stock of one size to Advance bookings waiting for it, oldest first (strict order, never
   // skips a booking, never allocates twice); every allocation is audited by allocate_incoming_inventory.
   if(!uuid(body.variant_id))return reply({error:"Choose a size"},400);
   const {data,error}=await admin.rpc("allocate_incoming_inventory",{p_actor_id:user.id,p_variant_id:body.variant_id});
   if(error)return reply({error:["22023","42501","P0002"].includes(error.code??"")?error.message:"Stock could not be allocated"},error.code==="42501"?403:409);
   return reply({success:true,result:data});
  }
  if(body.action==="variant_availability"){
   // Phase 1D: admin/manager; reason required; the history row is written by a database trigger, the audit row by the function.
   if(!uuid(body.variant_id)||typeof body.available!=="boolean")return reply({error:"Choose a size and whether it is available"},400);
   const {data,error}=await admin.rpc("admin_set_variant_availability",{p_actor_id:user.id,p_variant_id:body.variant_id,p_available:body.available,p_reason:typeof body.reason==="string"?body.reason.slice(0,500):null});
   if(error)return reply({error:["22023","42501","P0002"].includes(error.code??"")?error.message:"Availability could not be updated"},error.code==="42501"?403:409);
   return reply({success:true,result:data});
  }
  if(body.action==="order_status"){
   if(!uuid(body.order_id)||typeof body.status!=="string")return reply({error:"Invalid order update"},400);
   const {data,error}=await admin.rpc("admin_update_order_status",{p_actor_id:user.id,p_order_id:body.order_id,p_status:body.status,p_reason:typeof body.reason==="string"?body.reason.slice(0,500):null});
   if(error)return reply({error:error.message.includes("order")||error.message.includes("Order")?error.message:"Order status could not be updated"},409);
   return reply({success:true,result:data});
  }
  if(body.action==="assign_delivery"){
   if(!uuid(body.order_id)||!uuid(body.delivery_staff_id))return reply({error:"Choose an order and delivery staff member"},400);
   const {data:staff,error:staffError}=await admin.from("delivery_staff").select("id,user_id,is_active").eq("id",body.delivery_staff_id).maybeSingle();
   if(staffError||!staff||!staff.is_active)return reply({error:"Delivery staff member is not active"},404);
   const {data:staffRoles}=await admin.from("user_roles").select("role").eq("user_id",staff.user_id);
   if(!(staffRoles||[]).some((r:{role:string})=>r.role==="delivery_staff"))return reply({error:"Account is not registered as delivery staff"},409);
   const {data:order,error:orderError}=await admin.from("orders").select("id,status").eq("id",body.order_id).maybeSingle();
   if(orderError||!order)return reply({error:"Order not found"},404);
   if(["delivered","cancelled","refunded"].includes(order.status))return reply({error:"Closed orders cannot be assigned"},409);
   // 28 Nov 2026: an active assignment is never replaced silently. Moving it to another rider needs reassign:true and a
   // reason (audited as delivery_reassigned); an order already picked up stays with its rider.
   const {data:current}=await admin.from("delivery_assignments").select("delivery_staff_id,status").eq("order_id",body.order_id).maybeSingle();
   const reason=typeof body.reason==="string"?body.reason.trim().slice(0,500):"";
   if(current&&["assigned","accepted","picked_up"].includes(current.status)){
    if(current.delivery_staff_id===body.delivery_staff_id)return reply({success:true,unchanged:true});
    if(current.status==="picked_up")return reply({error:"This order is already out with a rider and cannot be reassigned"},409);
    if(body.reassign!==true)return reply({error:"This order is already assigned to another rider",already_assigned:true},409);
    if(reason.length<3)return reply({error:"Give a reason for reassigning this order"},400);
   }
   const {data,error}=await admin.from("delivery_assignments").upsert({order_id:body.order_id,delivery_staff_id:body.delivery_staff_id,assigned_by:user.id,status:"assigned",assigned_at:new Date().toISOString(),accepted_at:null,picked_up_at:null,delivered_at:null,delivery_note:null},{onConflict:"order_id"}).select().single();
   if(error)throw error;
   const moved=!!(current&&["assigned","accepted"].includes(current.status));
   await admin.from("audit_logs").insert({actor_id:user.id,action:moved?"delivery_reassigned":"delivery_assigned",entity_type:"order",entity_id:body.order_id,metadata:moved?{delivery_staff_id:body.delivery_staff_id,from_staff_id:current.delivery_staff_id,from_status:current.status,reason}:{delivery_staff_id:body.delivery_staff_id}});
   return reply({success:true,assignment:data});
  }
  if(body.action==="assign_delivery_batch"){
   // 28 Nov 2026: one rider, up to 20 packed orders (self-pickup: own delivery profile, up to 10); all-or-nothing and
   // audited per order in admin_assign_delivery_batch. Orders already assigned are refused, never silently moved.
   const ids=Array.isArray(body.order_ids)?body.order_ids:[];const self=body.self_pickup===true;
   if(!uuid(body.delivery_staff_id)||!ids.length||ids.length>(self?10:20)||!ids.every(uuid))return reply({error:self?"Choose 1 to 10 packed orders":"Choose a rider and 1 to 20 packed orders"},400);
   const {data,error}=await admin.rpc("admin_assign_delivery_batch",{p_actor_id:user.id,p_delivery_staff_id:body.delivery_staff_id,p_order_ids:ids,p_self_pickup:self});
   if(error)return reply({error:["22023","42501","P0002"].includes(error.code??"")?error.message:"The orders could not be assigned"},error.code==="42501"?403:409);
   return reply({success:true,result:data});
  }
  // Staff roles (Phase 1C): admins only; every role change goes through admin_grant_staff_role /
  // admin_revoke_staff_role, which write the role and its audit entry in one transaction.
  const STAFF_ROLES=["packer_staff","delivery_staff"];
  const staffChangeError=(e:{code?:string,message?:string})=>reply({error:["22023","42501","P0002"].includes(e.code??"")?e.message:"The staff change could not be completed"},e.code==="42501"?403:409);
  if(["invite_staff","invite_delivery_staff","revoke_staff_role","list_staff"].includes(body.action)&&!roles.includes("admin"))return reply({error:"Only an admin can manage staff accounts"},403);
  if(body.action==="invite_staff"||body.action==="invite_delivery_staff"){
   const role=body.action==="invite_delivery_staff"?"delivery_staff":body.role;
   if(!STAFF_ROLES.includes(role))return reply({error:"Choose packer or delivery staff"},400);
   const email=typeof body.email==="string"?body.email.trim().toLowerCase():"",name=typeof body.display_name==="string"?body.display_name.trim().slice(0,120):"",phone=typeof body.phone==="string"?body.phone.trim().slice(0,20):null;
   if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!name)return reply({error:"Enter a valid email and staff name"},400);
   let staffUserId:string|null=null;
   const {data:existing,error:lookupError}=await admin.from("profiles").select("id").eq("email",email).maybeSingle();if(lookupError)throw lookupError;
   if(existing?.id)staffUserId=existing.id; // existing account: its own name and phone are left unchanged
   else{const {data:invited,error:inviteError}=await admin.auth.admin.inviteUserByEmail(email,{data:{full_name:name}});if(inviteError||!invited.user)return reply({error:inviteError?.message||"Could not send invitation. Check Supabase email settings."},409);staffUserId=invited.user.id;
    if(phone)await admin.from("profiles").update({phone}).eq("id",staffUserId);}
   const {data:granted,error:grantError}=await admin.rpc("admin_grant_staff_role",{p_actor_id:user.id,p_user_id:staffUserId,p_role:role});
   if(grantError)return staffChangeError(grantError);
   let staff=null;
   if(role==="delivery_staff"){const {data,error:staffError}=await admin.from("delivery_staff").upsert({user_id:staffUserId,display_name:name,phone,vehicle_type:typeof body.vehicle_type==="string"?body.vehicle_type.slice(0,50):null,vehicle_number:typeof body.vehicle_number==="string"?body.vehicle_number.slice(0,30):null,is_active:true,is_available:true},{onConflict:"user_id"}).select().single();if(staffError)throw staffError;staff=data;}
   return reply({success:true,role,user_id:staffUserId,granted:granted?.granted??true,staff,invitation_sent:!existing?.id});
  }
  if(body.action==="revoke_staff_role"){
   if(!uuid(body.user_id)||!STAFF_ROLES.includes(body.role))return reply({error:"Choose a staff member and role"},400);
   const {data,error}=await admin.rpc("admin_revoke_staff_role",{p_actor_id:user.id,p_user_id:body.user_id,p_role:body.role,p_reason:typeof body.reason==="string"?body.reason.slice(0,500):null});
   if(error)return staffChangeError(error);
   return reply({success:true,result:data});
  }
  if(body.action==="list_staff"){
   const {data:rows,error}=await admin.from("user_roles").select("user_id,role").in("role",STAFF_ROLES);if(error)throw error;
   const ids=[...new Set((rows||[]).map((r:{user_id:string})=>r.user_id))];
   const {data:people,error:peopleError}=ids.length?await admin.from("profiles").select("id,full_name,email").in("id",ids):{data:[],error:null};if(peopleError)throw peopleError;
   return reply({staff:(rows||[]).map((r:{user_id:string,role:string})=>{const p=(people||[]).find((x:{id:string})=>x.id===r.user_id);return {user_id:r.user_id,role:r.role,name:p?.full_name||null,email:p?.email||null};})});
  }
  return reply({error:"Unknown admin operation"},400);
 }catch(e){console.error("admin-ops failed",e);return reply({error:"The request could not be completed"},500);}
});