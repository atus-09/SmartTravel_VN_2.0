"""Build deterministic P00 contract candidate v1, examples and message registry.
Generated files are owned by this script. Run with --write to intentionally
replace the previous generated drafts; this never touches shared.json or docs.
"""
import argparse
import json
import re
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / 'contracts'
SERVICES = ['identity', 'catalog', 'community', 'trip', 'ingestion', 'intelligence']
U = {'type': 'string', 'format': 'uuid'}
S = {'type': 'string', 'minLength': 1, 'maxLength': 1024}
V = {'type': 'integer', 'minimum': 1}
B = {'type': 'boolean'}
T = {'type': 'string', 'format': 'date-time'}
D = {'type': 'string', 'format': 'date'}
N = {'type': 'number', 'minimum': 0}

def enum(*values): return {'type': 'string', 'enum': list(values)}
def arr(item, limit=100): return {'type': 'array', 'items': item, 'maxItems': limit}
def obj(props, required=None):
    return {'type': 'object', 'properties': props, 'required': list(props) if required is None else required, 'additionalProperties': False}
def patch(model, exclude=()):
    props = {k: v for k, v in model['properties'].items() if k not in set(exclude) | {'version', 'created_at', 'updated_at', 'snapshot', 'source_version', 'distance_m', 'duration_seconds', 'fallback'}}
    return dict(obj(props, []), minProperties=1)
def page(model): return obj({'items': arr(model), 'next_cursor': {'type': ['string', 'null']}, 'as_of': T, 'watermark': V})
def batch(model): return obj({'items': arr(model), 'missing_ids': arr(U)})
IDS = obj({'ids': dict(arr(U), minItems=1, uniqueItems=True)})
ERROR = obj({'code': S, 'message': S, 'traceId': S, 'fieldErrors': arr(obj({'field': S, 'message': S}))})
ACK = obj({'request_id': U, 'status': enum('ACCEPTED', 'PENDING', 'COMPLETED'), 'version': V})
REPORT_QUEUE = obj({**ACK['properties'], 'review_id': U, 'reason': S, 'report_status': enum('OPEN','RESOLVED','DISMISSED'), 'review_content': S, 'place_id': U}, ACK['required'])
POINT = obj({'latitude': {'type': 'number', 'minimum': -90, 'maximum': 90}, 'longitude': {'type': 'number', 'minimum': -180, 'maximum': 180}})
PREF = obj({'category_ids': arr(U), 'travel_style_ids': arr(U), 'food_preference_ids': arr(U), 'budget_level': enum('LOW','MID','HIGH','CUSTOM'), 'budget_min': {'type':['number','null'],'minimum':0}, 'budget_max': {'type':['number','null'],'minimum':0}, 'currency': enum('VND'), 'personalization_enabled': B, 'consent_version': V, 'version': V})
USER = obj({'user_id': U, 'display_name': S, 'status': enum('ACTIVE', 'DISABLED', 'DELETED'), 'roles': arr(enum('USER', 'BUSINESS', 'ADMIN')), 'version': V})
STATUS = obj({'user_id': U, 'status': enum('ACTIVE', 'DISABLED', 'DELETED'), 'version': V})
TOKEN = obj({'access_token': S, 'refresh_token': S, 'token_type': enum('Bearer'), 'expires_in': {'type':'integer','minimum':1}})
TAXON = obj({'id': U, 'name': S, 'active': B, 'version': V})
TAG = obj({**TAXON['properties'], 'code': {'type': ['string', 'null'], 'maxLength': 64}}, TAXON['required'])
PLACE_MEDIA_ITEM = obj({
    'media_id': U,
    'object_key': S,
    'author': {'type': ['string', 'null'], 'maxLength': 1024},
    'license': {'type': ['string', 'null'], 'maxLength': 128},
    'source_page_url': {'type': ['string', 'null'], 'maxLength': 1024},
    'alt_text': {'type': ['string', 'null'], 'maxLength': 1024},
    'sort_order': {'type': ['integer', 'null']},
}, ['media_id', 'object_key'])
PLACE_SOURCE_REF = obj({
    'source_ref_id': U,
    'source': {'type': 'string', 'minLength': 1, 'maxLength': 64},
    'external_id': {'type': 'string', 'minLength': 1, 'maxLength': 255},
    'place_id': U,
    'batch_id': {'type': ['string', 'null'], 'maxLength': 64},
    'created_at': T,
    'updated_at': T,
}, ['source_ref_id', 'source', 'external_id', 'place_id', 'created_at', 'updated_at'])
PLACE_SOURCE_REF_WRITE = obj({
    'source': {'type': 'string', 'minLength': 1, 'maxLength': 64},
    'external_id': {'type': 'string', 'minLength': 1, 'maxLength': 255},
    'place_id': U,
    'batch_id': {'type': ['string', 'null'], 'maxLength': 64},
}, ['source', 'external_id', 'place_id'])
CATEGORY = obj({'id': U, 'code': {'type': 'string', 'minLength': 1, 'maxLength': 64}, 'name': S, 'active': B, 'version': V}, ['id', 'name', 'active', 'version'])
GEO = obj({'id': U, 'name': S, 'code': {'type': 'string', 'minLength': 1, 'maxLength': 64}, 'parent_id': {'type':['string','null'],'format':'uuid'}, 'level': enum('COUNTRY','PROVINCE','DISTRICT','WARD'), 'aliases': arr(S), 'status': enum('ACTIVE','RETIRED'), 'valid_from': D, 'valid_to': {'type':['string','null'],'format':'date'}, 'version': V}, ['id','name','parent_id','level','aliases','version'])
GEO_WRITE = obj({'name': S, 'code': {'type': 'string', 'minLength': 1, 'maxLength': 64}, 'parent_id': {'type':['string','null'],'format':'uuid'}, 'level': enum('COUNTRY','PROVINCE','DISTRICT','WARD'), 'aliases': arr(S), 'status': enum('ACTIVE','RETIRED'), 'valid_from': D, 'valid_to': {'type':['string','null'],'format':'date'}}, [])
GEO_WRITE['minProperties'] = 1
DEST_EVENT = obj({'destination_id': U, 'name': S, 'status': enum('ACTIVE','INACTIVE'), 'geographic_unit_ids': arr(U), 'version': V})
DEST_HTTP = obj({**DEST_EVENT['properties'], 'aliases': arr(S)}, DEST_EVENT['required'])
DEST_WRITE = obj({'name': S, 'geographic_unit_ids': arr(U), 'aliases': arr(S), 'status': enum('DRAFT','PUBLISHED','HIDDEN','ARCHIVED')}, [])
DEST_WRITE['minProperties'] = 1
DEST = DEST_EVENT
HOURS = obj({'weekday': {'type':'integer','minimum':0,'maximum':6}, 'open': {'type':'string','pattern':'^([01][0-9]|2[0-3]):[0-5][0-9]$'}, 'close': {'type':'string','pattern':'^([01][0-9]|2[0-3]):[0-5][0-9]$'}, 'overnight': B})
PRICE_UNIT = {'type': ['string', 'null'], 'enum': ['PER_ITEM', 'PER_PERSON', 'PER_TICKET', 'PER_VISIT', 'PER_NIGHT', None]}
PRICE_STATUS = enum('UNKNOWN', 'FREE', 'VERIFIED')
NULLABLE_PRICE = {'type': ['number', 'null'], 'minimum': 0}
NULLABLE_TEXT = {'type': ['string', 'null'], 'maxLength': 1024}
NULLABLE_TS = {'type': ['string', 'null'], 'format': 'date-time'}
PLACE = obj({'place_id': U, 'name': S, 'name_en': {'type':['string','null'],'maxLength':240}, 'address': S,
    'description': {'type':['string','null']}, 'status': enum('DRAFT','PUBLISHED','HIDDEN','ARCHIVED'), 'version': V,
    **POINT['properties'], 'category_ids': arr(U), 'tag_ids': arr(U), 'amenity_ids': arr(U), 'geographic_unit_id': U,
    'destination_ids': arr(U), 'price': NULLABLE_PRICE,
    'price_min': NULLABLE_PRICE, 'price_max': NULLABLE_PRICE,
    'rating_avg': {'type':['number','null'],'minimum':0,'maximum':5},
    'review_count': {'type':['integer','null'],'minimum':0}, 'currency': enum('VND'),
    'opening_hours': arr(HOURS, 28), 'media_keys': arr(S), 'source_version': V})
PUBLIC_PLACE = obj({**PLACE['properties'], 'status': enum('PUBLISHED')})
PLACE_PRICING_PUBLIC_PROPS = {'price_unit': PRICE_UNIT, 'price_status': PRICE_STATUS, 'price_source_url': NULLABLE_TEXT, 'price_verified_at': NULLABLE_TS}
CATALOG_PUBLIC_PLACE = obj({**PLACE['properties'], 'status': enum('PUBLISHED'), **PLACE_PRICING_PUBLIC_PROPS, 'media': arr(PLACE_MEDIA_ITEM)}, list(PLACE['properties']))
CATALOG_PLACE = obj({**PLACE['properties'], **PLACE_PRICING_PUBLIC_PROPS, 'price_source_note': NULLABLE_TEXT, 'media': arr(PLACE_MEDIA_ITEM)}, list(PLACE['properties']))
# HTTP read metadata must not silently change the frozen v1 event payload or
# permit clients to write server-owned rating/publication fields.
PLACE_EVENT = obj({k:v for k,v in PLACE['properties'].items() if k not in {
    'name_en','address','description','price_min','price_max','rating_avg','review_count'}})
PLACE_WRITE = patch(obj({k:CATALOG_PLACE['properties'][k] for k in (
    'name','name_en','address','description','latitude','longitude','category_ids',
    'tag_ids','amenity_ids','geographic_unit_id','destination_ids','price','price_min','price_max',
    'price_unit','price_status','price_source_url','price_source_note','price_verified_at','currency',
    'opening_hours','media_keys')}))
NULLABLE_UUID = {'type': ['string', 'null'], 'format': 'uuid'}
SCHEDULE_ITEM = obj({
    'schedule_id': U,
    'starts_at': T,
    'ends_at': T,
    'timezone': {'type': 'string', 'minLength': 1, 'maxLength': 64},
    'status': enum('ACTIVE', 'CANCELLED'),
    'cancel_reason': NULLABLE_TEXT,
    'cancelled_at': NULLABLE_TS,
}, ['schedule_id', 'starts_at', 'ends_at', 'timezone', 'status'])
SCHEDULE_WRITE = obj({
    'schedule_id': NULLABLE_UUID,
    'starts_at': T,
    'ends_at': T,
    'timezone': {'type': 'string', 'minLength': 1, 'maxLength': 64},
}, ['starts_at', 'ends_at'])
OFFER_BASE_REQUIRED = ['offering_id','place_id','type','name','price','currency','version']
OFFER_PUBLIC = obj({
    'offering_id':U,'place_id':NULLABLE_UUID,'destination_id':NULLABLE_UUID,
    'type':enum('SERVICE','TOUR','EVENT','ACTIVITY','EXPERIENCE'),'name':S,
    'description':{'type':['string','null']},
    'price':NULLABLE_PRICE,'price_min':NULLABLE_PRICE,'price_max':NULLABLE_PRICE,
    'price_unit':PRICE_UNIT,'price_status':PRICE_STATUS,'price_source_url':NULLABLE_TEXT,'price_verified_at':NULLABLE_TS,
    'source_url':NULLABLE_TEXT,'verified_at':NULLABLE_TS,'lunar_note':NULLABLE_TEXT,
    'cancel_reason':NULLABLE_TEXT,'cancelled_at':NULLABLE_TS,
    'schedules':arr(SCHEDULE_ITEM, 100),
    'is_primary':B,'currency':enum('VND'),'version':V
}, OFFER_BASE_REQUIRED)
OFFER = obj({**OFFER_PUBLIC['properties'],'price_source_note':NULLABLE_TEXT,'status':enum('DRAFT','PUBLISHED','HIDDEN','ARCHIVED','CANCELLED')}, OFFER_BASE_REQUIRED)
OFFER_CREATE = patch(obj({k:OFFER['properties'][k] for k in (
    'place_id','destination_id','type','name','description','price','price_min','price_max','price_unit','price_status',
    'price_source_url','price_source_note','price_verified_at','source_url','verified_at','lunar_note',
    'is_primary','currency')}))
OFFER_CREATE['properties']['schedules'] = arr(SCHEDULE_WRITE, 100)
OFFER_PATCH = patch(obj({k:OFFER['properties'][k] for k in (
    'place_id','destination_id','type','name','description','price','price_min','price_max','price_unit','price_status',
    'price_source_url','price_source_note','price_verified_at','source_url','verified_at','lunar_note','cancel_reason',
    'is_primary','currency','status')}))
OFFER_PATCH['properties']['schedules'] = arr(SCHEDULE_WRITE, 100)
FESTIVAL_PUBLIC = obj({
    'festival_id':U,'offering_id':U,'place_id':NULLABLE_UUID,'place_name':NULLABLE_TEXT,
    'destination_id':NULLABLE_UUID,'destination_name':NULLABLE_TEXT,
    'name':S,'description':{'type':['string','null']},
    'status':enum('PUBLISHED','CANCELLED'),
    'source_url':NULLABLE_TEXT,'verified_at':NULLABLE_TS,'lunar_note':NULLABLE_TEXT,
    'cancel_reason':NULLABLE_TEXT,'cancelled_at':NULLABLE_TS,
    'price':NULLABLE_PRICE,'price_min':NULLABLE_PRICE,'price_max':NULLABLE_PRICE,
    'price_unit':PRICE_UNIT,'price_status':PRICE_STATUS,'currency':enum('VND'),
    'match_confidence':{'type':['string','null'],'enum':['CONFIRMED','NEEDS_VERIFICATION',None]},
    'schedules':arr(SCHEDULE_ITEM, 100),'version':V
}, ['festival_id','offering_id','name','status','schedules','version'])
FESTIVAL_CANCEL = obj({'reason':{'type':'string','minLength':1,'maxLength':1024}}, ['reason'])
FESTIVAL_CLONE = obj({}, [])
BUSINESS = obj({'business_id':U,'name':S,'status':enum('PENDING','VERIFIED','SUSPENDED'),'version':V})
CLAIM = obj({'claim_id':U,'business_id':U,'place_id':U,'owner_user_id':U,'status':enum('PENDING','APPROVED','REJECTED','REVOKED'),'version':V})
REVIEW = obj({'review_id':U,'user_id':U,'place_id':U,'rating':{'type':'integer','minimum':1,'maximum':5},'content':S,'author_name':{'type':'string','maxLength':120},'media_keys':arr(S),'media':arr(obj({'media_id':U,'url':S})),'status':enum('PENDING','APPROVED','REJECTED','HIDDEN','DELETED'),'version':V}, ['review_id','user_id','place_id','rating','content','media_keys','status','version'])
RATING = obj({'place_id':U,'count':{'type':'integer','minimum':0},'sum':{'type':'integer','minimum':0},'version':V,'as_of':T})
COLLECTION = obj({'collection_id':U,'owner_id':U,'name':S,'visibility':enum('PUBLIC','PRIVATE'),'version':V})
COLLECTION_ITEM = obj({'item_id':U,'place_id':U,'note':S,'rank':N,'version':V})
# Explicit whitelist: arbitrary JSON cannot change protected canonical fields.
FIELDS = obj({'name':S,'category_ids':arr(U),**POINT['properties'],'opening_hours':arr(HOURS,28),'price':{'type':['number','null'],'minimum':0},'currency':enum('VND')}, [])
FIELDS['minProperties'] = 1
CONTRIBUTION = obj({'contribution_id':U,'user_id':U,'type':enum('ADD','EDIT'),'target_id':{'type':['string','null'],'format':'uuid'},'expected_version':{'type':'integer','minimum':0},'fields':FIELDS,'status':enum('PENDING','APPROVED','APPLYING','APPLIED','APPLY_FAILED','REJECTED','WITHDRAWN'),'version':V})
TIME = {'type':'string','pattern':'^([01][0-9]|2[0-3]):[0-5][0-9]$'}
NULLABLE_TIME = {'type':['string','null'],'pattern':'^([01][0-9]|2[0-3]):[0-5][0-9]$'}
TRANSPORT_MODE = enum('MOTORBIKE','DRIVE','BICYCLE','WALK','SELF_MANAGED')
ACTIVITY_TYPE = enum('VISIT','BREAKFAST','LUNCH','DINNER','CAFE','STAY')
TRIP = obj({'trip_id':U,'owner_id':U,'name':S,'start_date':D,'end_date':D,'timezone':enum('Asia/Ho_Chi_Minh'),'currency':enum('VND'),'budget':N,'default_transport_mode':TRANSPORT_MODE,'state':enum('DRAFT','PLANNED','COMPLETED','CANCELLED'),'version':V})
SEGMENT = obj({'segment_id':U,'destination_id':U,'start_date':D,'end_date':D,'version':V})
DAY = obj({'day_id':U,'date':D,'start_time':TIME,'version':V})
ITEM = obj({'item_id':U,'place_id':U,'note':{'type':'string','minLength':0,'maxLength':1024},'duration_minutes':{'type':'integer','minimum':0},'planned_start':NULLABLE_TIME,'activity_type':ACTIVITY_TYPE,'locked':B,'rank':N,'source_version':V,'snapshot':CATALOG_PLACE,'version':V})
TRANSFER = obj({'transfer_id':U,'from_item_id':U,'to_item_id':U,'mode':enum('WALK','DRIVE','MOTORBIKE','BICYCLE'),'distance_m':N,'duration_seconds':{'type':['integer','null'],'minimum':0},'fallback':B,'version':V})
TRIP_FESTIVAL_MATCH = obj({
    'match_id':U,'trip_id':U,'trip_destination_id':U,'destination_name':NULLABLE_TEXT,
    'festival_id':U,'schedule_id':U,'festival_name':S,'festival_version':V,
    'place_id':NULLABLE_UUID,'place_name':NULLABLE_TEXT,'source_url':NULLABLE_TEXT,
    'cancel_reason':NULLABLE_TEXT,'matched_from':T,'matched_until':T,
    'match_confidence':enum('CONFIRMED','NEEDS_VERIFICATION'),
    'match_status':enum('ACTIVE','CANCELLED','STALE'),
    'dismissed_at':NULLABLE_TS,'added_item_id':NULLABLE_UUID,'version':V
}, ['match_id','trip_id','trip_destination_id','festival_id','schedule_id','festival_name','festival_version','matched_from','matched_until','match_confidence','match_status','version'])
TRIP_FESTIVAL_LIST = obj({'items':arr(TRIP_FESTIVAL_MATCH, 200),'catalog_unavailable':B,'as_of':T,'watermark':V})
TRIP_FESTIVAL_ADD = obj({'day_id':U,'planned_start':NULLABLE_TIME,'duration_minutes':{'type':'integer','minimum':0,'maximum':1440},'note':{'type':'string','minLength':0,'maxLength':1024}}, ['day_id'])
TRIP_FESTIVAL_DISMISS = obj({}, [])
POLICY = obj({'source_id':U,'source_version':V,'license_version':S,'allow_storage':B,'allow_training':B,'status':enum('PERMITTED','REVOKED')})
SOURCE = obj({**POLICY['properties'],'name':S,'uri':{'type':'string','format':'uri'},'secret_reference':S,'version':V})
JOB = obj({'job_id':U,'source_id':U,'status':enum('QUEUED','RUNNING','SUCCEEDED','PARTIAL','FAILED','CANCELLED'),'mode':enum('FULL','INCREMENTAL','REPLAY'),'checkpoint':{'type':['string','null']},'version':V})
IMPORT_ITEM = obj({'item_id':U,'command_id':U,'status':enum('PENDING','NEEDS_REVIEW','APPLIED','REJECTED','FAILED'),'proposed_place_id':U,'error_code':{'type':['string','null']},'version':V})
INTERACTION = obj({'event_id':U,'session_id':U,'type':enum('SEARCH','PLACE_VIEW'),'place_id':{'type':['string','null'],'format':'uuid'},'query':{'type':['string','null'],'maxLength':512},'occurred_at':T})
RECOMMEND_REQUEST = obj({'topN':{'type':'integer','minimum':1,'maximum':50},'currency':enum('VND'),'category_ids':arr(U),'budget':N,**POINT['properties'],'radius_m':{'type':'number','minimum':1,'maximum':100000}}, ['topN','currency'])
RECOMMEND_RESPONSE = obj({'request_id':U,'version':S,'data_as_of':T,'fallback':B,'items':arr(obj({'place_id':U,'score':{'type':'number'},'explanation':S}),50)})
DATASET = obj({'dataset_id':U,'version':V,'checksum':{'type':'string','pattern':'^[a-f0-9]{64}$'},'feature_schema_version':V,'source_ids':arr(U),'status':enum('BUILDING','READY','REVOKED','FAILED')})
TRAIN = obj({'job_id':U,'dataset_id':U,'status':enum('QUEUED','RUNNING','SUCCEEDED','FAILED','CANCELLED'),'seed':{'type':'integer','minimum':0},'code_revision':S,'version':V})
MODEL = obj({'model_id':U,'model_version_id':U,'status':enum('TRAINED','VALIDATED','ACTIVE','REVOKED'),'metrics':obj({'precision_at_10':{'type':'number','minimum':0,'maximum':1},'ndcg_at_10':{'type':'number','minimum':0,'maximum':1}}),'version':V})
NOTIFICATION = obj({'notification_id':U,'user_id':U,'title':S,'read':B,'version':V})

specs = {s:{'openapi':'3.1.0','info':{'title':f'SmartTravel {s}', 'version':'1.0.0-candidate', 'description':'P00 contract candidate. Technical validation is not human approval.'},'paths':{},'components':{'securitySchemes':{'bearerAuth':{'type':'http','scheme':'bearer','bearerFormat':'JWT'}}}} for s in SERVICES}
examples = {s:{} for s in SERVICES}

def sample(schema, name=''):
    if 'const' in schema: return schema['const']
    if 'enum' in schema: return schema['enum'][0]
    kind = schema.get('type')
    if isinstance(kind,list):
        if name in ['parent_id','target_id','budget_min','budget_max','recommendation_request_id','next_cursor','planned_start','valid_to']: return None
        kind = next(t for t in kind if t != 'null')
    if kind == 'object': return {k:sample(v,k) for k,v in schema.get('properties',{}).items()}
    if kind == 'array':
        if name in ['travel_style_ids','food_preference_ids']: return []
        return [sample(schema['items'], name[:-1] if name.endswith('s') else name)] if schema.get('maxItems',1) else []
    if kind in ['number','integer']:
        if name=='latitude': return 10.762622
        if name=='longitude': return 106.660172
        return schema.get('minimum', 1)
    if kind == 'boolean': return name=='active'
    if schema.get('format') == 'uuid':
        prefix = {'place_id':'10000000','category_id':'20000000','source_id':'30000000','trip_id':'40000000','model_id':'50000000','model_version_id':'50000000'}.get(name, '00000000')
        return prefix + '-0000-4000-8000-000000000001'
    if schema.get('format') == 'date-time': return '2026-10-08T00:00:00Z'
    if schema.get('format') == 'date': return '2026-10-08'
    if schema.get('format') == 'uri': return 'https://example.invalid/synthetic'
    if schema.get('format') == 'email': return 'fixture@example.invalid'
    if 'pattern' in schema:
        if '[a-f0-9]{64}' in schema['pattern']: return 'a'*64
        if 'trace' == name: return '00-'+'a'*32+'-'+'b'*16+'-01'
        if '[0-9]' in schema['pattern']: return '17:00' if name=='close' else '09:00'
    if name in ['access_token','refresh_token','password','token']: return 'synthetic-not-a-credential'
    return 'synthetic' + 'x' * max(0, schema.get('minLength', 1) - len('synthetic'))

def op(service, path, method, name, request=None, response=None, code=200, public=False, scope=None, version=False, idem=False, queries=None):
    params = [{'name':match,'in':'path','required':True,'schema':U} for match in re.findall(r'\{(\w+)\}',path)]
    params.append({'name':'X-Correlation-ID','in':'header','required':False,'schema':U})
    if version: params.append({'name':'If-Match','in':'header','required':True,'schema':{'type':'string','pattern':'^"[1-9][0-9]*"$'},'example':'"1"'})
    if idem: params.append({'name':'Idempotency-Key','in':'header','required':True,'schema':{'type':'string','minLength':1,'maxLength':128}})
    if response and 'next_cursor' in response.get('properties',{}):
        params += [{'name':'cursor','in':'query','required':False,'schema':S},{'name':'limit','in':'query','required':False,'schema':{'type':'integer','minimum':1,'maximum':100,'default':20}}]
    for key, schema in (queries or {}).items(): params.append({'name':key,'in':'query','required':False,'schema':schema})
    operation = {'operationId':name,'security':[] if public else [{'bearerAuth':[]}], 'x-required-scope':scope or (f'{service}:admin' if '/admin/' in path else f'{service}:{"read" if method=="get" else "write"}'), 'parameters':params,
        'responses':{str(code):{'description':'Success',**({'content':{'application/json':{'schema':response}}} if response else {})},
        **{str(c):{'description':reason,'content':{'application/json':{'schema':ERROR}}} for c,reason in [(400,'Invalid input'),(401,'Invalid JWT'),(403,'Insufficient permission'),(404,'Not found or not visible'),(409,'Version/idempotency conflict'),(422,'Business invariant'),(428,'Missing precondition'),(429,'Rate limit'),(503,'Dependency unavailable')]}}}
    if request: operation['requestBody']={'required':True,'content':{'application/json':{'schema':request}}}
    specs[service]['paths'].setdefault(path,{})[method] = operation
    case = {'path':re.sub(r'\{(\w+)\}',lambda m:sample(U,m.group(1)),path),'method':method.upper(),'status':code,'headers':{'If-Match':'"1"','Idempotency-Key':'synthetic-fixed-key'}}
    if request: case['request']=sample(request)
    if response: case['response']=sample(response)
    if request is IDS and response and 'items' in response.get('properties',{}):
        item_schema=response['properties']['items']['items']
        key=next(iter(item_schema['properties']))
        case['request']['ids']=[sample(U,key)]
        case['response']['missing_ids']=[]
    if name=='public_categories': case['response']['items'][0]['id']=sample(U,'category_id')
    examples[service][name] = case

def crud(service,path,model,id_field,create=None,public_read=False,update=None):
    tag = service + '_' + re.sub(r'[^a-zA-Z0-9]+','_',path).strip('_')
    op(service,path,'get',tag+'_list',response=page(model),public=public_read)
    op(service,path,'post',tag+'_create',request=create or patch(model,[id_field,'owner_id','user_id','status','state']),response=model,code=201,idem=True,version='{' in path)
    detail = path + '/{' + id_field + '}'
    op(service,detail,'get',tag+'_get',response=model,public=public_read)
    op(service,detail,'patch',tag+'_update',request=update or patch(model,[id_field,'owner_id','user_id','status','state']),response=model,version=True,idem=True)
    op(service,detail,'delete',tag+'_delete',code=204,version=True,idem=True)

# Identity: no client role/owner override on public registration/profile.
EMAIL={'type':'string','format':'email','maxLength':254}
PASSWORD={'type':'string','minLength':12,'maxLength':128}
op('identity','/api/v1/auth/register','post','register',obj({'email':EMAIL,'password':PASSWORD,'display_name':{'type':'string','minLength':1,'maxLength':120}}),ACK,202,public=True,idem=True)
op('identity','/api/v1/auth/login','post','login',obj({'email':EMAIL,'password':PASSWORD}),TOKEN,public=True)
for route in ['refresh','logout']:
    op('identity','/api/v1/auth/'+route,'post',route,obj({'refresh_token':S}),TOKEN if route=='refresh' else None,200 if route=='refresh' else 204,public=True)
for route, request in [('verify-email',obj({'token':S})),('resend-verification',obj({'email':EMAIL})),('forgot-password',obj({'email':EMAIL})),('reset-password',obj({'token':S,'password':PASSWORD}))]:
    op('identity','/api/v1/auth/'+route,'post',route.replace('-','_'),request,ACK,202,public=True)
specs['identity']['paths']['/api/v1/auth/resend-verification']['post']['description']='Accepts an email without revealing account existence. Only PENDING accounts receive a replacement verification token (24 hours); requests within 60 seconds are accepted without another mail job. Existing tokens are superseded. Account/IP rate limits also apply.'
specs['identity']['paths']['/api/v1/auth/login']['post']['description']='A correct password for a PENDING account returns 403 EMAIL_NOT_VERIFIED. Incorrect credentials and unavailable accounts return 401.'
op('identity','/api/v1/me','get','profile',response=USER)
op('identity','/api/v1/me','patch','updateProfile',obj({'display_name':S}),USER,version=True)
op('identity','/api/v1/me/password','put','changePassword',obj({'current_password':PASSWORD,'new_password':PASSWORD}),code=204)
op('identity','/api/v1/me/preferences','get','getPreferences',response=PREF)
op('identity','/api/v1/me/preferences','put','putPreferences',patch(PREF),PREF,version=True,idem=True)
op('identity','/api/v1/preference-options','get','preferenceOptions',response=page(obj({'option_id':U,'kind':enum('TRAVEL_STYLE','FOOD_PREFERENCE'),'name':S,'active':B,'version':V})),public=True)
SESSION=obj({'session_id':U,'created_at':T,'expires_at':T})
op('identity','/api/v1/me/sessions','get','listSessions',response=page(SESSION))
op('identity','/api/v1/me/sessions/{session_id}','delete','revokeSession',code=204)
op('identity','/api/v1/me/notifications','get','listNotifications',response=page(NOTIFICATION))
op('identity','/api/v1/me/notifications/{notification_id}/read','patch','readNotification',response=NOTIFICATION,idem=True)
NOTIFICATION_PREFS=obj({'festival_notifications_enabled':B})
op('identity','/api/v1/me/notification-preferences','get','getNotificationPreferences',response=NOTIFICATION_PREFS,scope='identity:read')
op('identity','/api/v1/me/notification-preferences','put','putNotificationPreferences',request=NOTIFICATION_PREFS,response=NOTIFICATION_PREFS,scope='identity:write')
op('identity','/api/v1/me/deletion-requests','post','requestDeletion',obj({'policy_version':V}),ACK,202,idem=True)
op('identity','/api/v1/admin/users','get','adminUsers',response=page(USER),scope='identity:admin')
op('identity','/api/v1/admin/users/{user_id}/status','patch','adminUserStatus',obj({'status':enum('ACTIVE','DISABLED')}),USER,scope='identity:admin',version=True)
op('identity','/api/v1/admin/users/{user_id}/roles','put','adminUserRoles',obj({'roles':arr(enum('USER','BUSINESS','ADMIN'))}),USER,scope='identity:admin',version=True)
op('identity','/.well-known/jwks.json','get','jwks',response=obj({'keys':arr(obj({'kty':enum('RSA'),'use':enum('sig'),'alg':enum('RS256'),'kid':S,'n':S,'e':S}))}),public=True)
op('identity','/internal/v1/users/status/batch','post','userStatusBatch',IDS,batch(STATUS),scope='identity:status:read')
op('identity','/internal/v1/users/preferences/batch','post','preferencesBatch',IDS,batch(obj({'user_id':U,**PREF['properties']})),scope='identity:preferences:read')
op('identity','/internal/v1/deletion-requests/{request_id}','get','deletionStatus',response=ACK,scope='identity:deletion:read')
# Catalog public reads and protected administration.
crud('catalog','/api/v1/admin/places',CATALOG_PLACE,'place_id',create=PLACE_WRITE,update=PLACE_WRITE)
op('catalog','/api/v1/places','get','searchPlaces',response=page(CATALOG_PUBLIC_PLACE),public=True,queries={'q':S,'categoryId':U,'geographicUnitId':U,'destinationId':U,'minPrice':N,'maxPrice':N,'priceUnit':enum('PER_ITEM','PER_PERSON','PER_TICKET','PER_VISIT','PER_NIGHT'),'priceMatch':enum('LEGACY','OVERLAP'),'includeUnknownPrice':B,'freeOnly':B,'minRating':{'type':'number','minimum':0,'maximum':5},'lat':POINT['properties']['latitude'],'lon':POINT['properties']['longitude'],'radiusM':{'type':'number','minimum':1},'type':S})
op('catalog','/api/v1/places/{place_id}','get','getPlace',response=CATALOG_PUBLIC_PLACE,public=True)
op('catalog','/api/v1/admin/places/{place_id}/status','put','placeStatus',obj({'status':enum('DRAFT','PUBLISHED','HIDDEN','ARCHIVED')}),CATALOG_PLACE,scope='catalog:admin',version=True)
for name, model, key in [('geographic-units',GEO,'id'),('destinations',DEST_HTTP,'destination_id'),('categories',CATEGORY,'id'),('tags',TAG,'id'),('amenities',TAXON,'id'),('offerings',OFFER,'offering_id')]:
    if name == 'categories':
        crud('catalog','/api/v1/admin/'+name,model,key,create=patch(CATEGORY,['id']),update=patch(CATEGORY,['id','code']))
    elif name == 'tags':
        crud('catalog','/api/v1/admin/'+name,model,key,create=patch(TAG,['id']),update=patch(TAG,['id','code']))
    elif name == 'geographic-units':
        crud('catalog','/api/v1/admin/'+name,model,key,create=GEO_WRITE,update=GEO_WRITE)
    elif name == 'destinations':
        crud('catalog','/api/v1/admin/'+name,model,key,create=DEST_WRITE,update=DEST_WRITE)
    elif name == 'offerings':
        crud('catalog','/api/v1/admin/'+name,model,key,create=OFFER_CREATE,update=OFFER_PATCH)
    else:
        crud('catalog','/api/v1/admin/'+name,model,key)
    op('catalog','/api/v1/'+name,'get','public_'+name.replace('-','_'),response=page(OFFER_PUBLIC if name=='offerings' else model),public=True)
# Plan 02 Phase 3 (X9): offering prices are nullable so clients can clear them explicitly with null.
offering_patch = specs['catalog']['paths']['/api/v1/admin/offerings/{offering_id}']['patch']
offering_patch['description'] = 'Additive P03/Plan02 revision: optional status and nullable pricing fields (price/price_min/price_max, price_unit, price_status, source URL/note, verified_at, is_primary).'
op('catalog','/api/v1/places/{place_id}/offerings','get','placeOfferings',response=page(OFFER_PUBLIC),public=True)
op('catalog','/api/v1/festivals','get','listFestivals',response=page(FESTIVAL_PUBLIC),public=True,queries={'destinationId':U,'geographicUnitId':U,'from':D,'to':D})
op('catalog','/api/v1/festivals/{festival_id}','get','getFestival',response=FESTIVAL_PUBLIC,public=True)
op('catalog','/api/v1/places/{place_id}/festivals','get','placeFestivals',response=page(FESTIVAL_PUBLIC),public=True,queries={'from':D,'to':D})
op('catalog','/api/v1/admin/festivals/{festival_id}/cancel','post','cancelFestival',request=FESTIVAL_CANCEL,response=OFFER,scope='catalog:admin',version=True,idem=True)
op('catalog','/api/v1/admin/festivals/{festival_id}/schedules/{schedule_id}/cancel','post','cancelFestivalSchedule',request=FESTIVAL_CANCEL,response=OFFER,scope='catalog:admin',version=True,idem=True)
op('catalog','/api/v1/admin/festivals/{festival_id}/clone-next-year','post','cloneFestivalNextYear',request=FESTIVAL_CLONE,response=OFFER,code=201,scope='catalog:admin',idem=True)
op('catalog','/api/v1/admin/place-source-refs','get','listPlaceSourceRefs',response=page(PLACE_SOURCE_REF),scope='catalog:admin',queries={'source':S,'externalId':S,'placeId':U,'batchId':S})
op('catalog','/api/v1/admin/place-source-refs','post','upsertPlaceSourceRef',request=PLACE_SOURCE_REF_WRITE,response=PLACE_SOURCE_REF,code=201,scope='catalog:admin',idem=True)
crud('catalog','/api/v1/businesses',BUSINESS,'business_id')
MEMBER=obj({'member_id':U,'user_id':U,'role':enum('OWNER','EDITOR'),'version':V})
crud('catalog','/api/v1/businesses/{business_id}/members',MEMBER,'member_id')
op('catalog','/api/v1/businesses/{business_id}/verification','post','verifyBusiness',obj({'evidence_keys':arr(S)}),ACK,202,idem=True)
op('catalog','/api/v1/businesses/{business_id}/claims','post','createClaim',obj({'place_id':U,'evidence_keys':arr(S)}),CLAIM,201,idem=True)
CHANGE=obj({'change_request_id':U,'claim_id':U,'fields':FIELDS,'expected_version':V,'status':enum('PENDING','APPLIED','REJECTED'),'version':V})
op('catalog','/api/v1/claims/{claim_id}/change-requests','post','changeRequest',obj({'fields':FIELDS,'expected_version':V}),CHANGE,202,idem=True)
for resource in ['claims','change-requests','business-verifications','media']:
    op('catalog',f'/api/v1/admin/{resource}/{{id}}/review','post','adminReview_'+resource.replace('-','_'),obj({'action':enum('APPROVE','REJECT','REVOKE'),'reason':S}),ACK,202,scope='catalog:admin',version=True,idem=True)
op('catalog','/internal/v1/places/batch','post','placeBatch',IDS,batch(CATALOG_PUBLIC_PLACE),scope='catalog:places:read')
op('catalog','/internal/v1/places/validate','post','validatePlaces',IDS,batch(obj({'place_id':U,'public':B,'version':V})),scope='catalog:places:read')
op('catalog','/internal/v1/places/snapshot','get','placeSnapshot',response=page(CATALOG_PLACE),scope='catalog:places:read')
op('catalog','/internal/v1/places/candidates','post','placeCandidates',obj({'name':S,**POINT['properties']}),batch(CATALOG_PLACE),scope='catalog:candidates:read')
# Community: content moderation is separate from owner edits.
op('community','/api/v1/places/{place_id}/reviews','get','placeReviews',response=page(REVIEW),public=True)
op('community','/api/v1/places/{place_id}/reviews','post','createReview',obj({'rating':REVIEW['properties']['rating'],'content':S,'media_keys':arr(S)}),REVIEW,201,idem=True)
op('community','/api/v1/reviews/{review_id}','patch','editReview',obj({'rating':REVIEW['properties']['rating'],'content':S,'media_keys':arr(S)}),REVIEW,version=True)
op('community','/api/v1/reviews/{review_id}','delete','deleteReview',code=204,version=True)
op('community','/api/v1/reviews/{review_id}/reports','post','reportReview',obj({'reason':S}),ACK,202,idem=True)
op('community','/api/v1/me/favorites','get','listFavorites',response=page(obj({'place_id':U,'created_at':T})))
for method in ['put','delete']: op('community','/api/v1/me/favorites/{place_id}',method,method+'Favorite',code=204)
crud('community','/api/v1/me/collections',COLLECTION,'collection_id',obj({'name':S,'visibility':enum('PUBLIC','PRIVATE')}))
op('community','/api/v1/collections/{collection_id}','get','publicCollection',response=COLLECTION,public=True)
crud('community','/api/v1/collections/{collection_id}/items',COLLECTION_ITEM,'item_id',obj({'place_id':U,'note':S}))
op('community','/api/v1/collections/{collection_id}/items/order','put','orderCollection',obj({'item_ids':dict(arr(U),uniqueItems=True)}),ACK,version=True)
op('community','/api/v1/contributions','post','createContribution',obj({'type':enum('ADD','EDIT'),'target_id':{'type':['string','null'],'format':'uuid'},'expected_version':{'type':'integer','minimum':0},'fields':FIELDS}),CONTRIBUTION,201,idem=True)
op('community','/api/v1/me/contributions','get','myContributions',response=page(CONTRIBUTION))
op('community','/api/v1/contributions/{contribution_id}','patch','editContribution',obj({'fields':FIELDS}),CONTRIBUTION,version=True)
op('community','/api/v1/contributions/{contribution_id}/withdraw','post','withdrawContribution',response=CONTRIBUTION,version=True)
for resource, model in [('reviews',REVIEW),('contributions',CONTRIBUTION),('reports',REPORT_QUEUE)]:
    op('community','/api/v1/admin/'+resource,'get','moderationList_'+resource,response=page(model),scope='community:admin')
    op('community',f'/api/v1/admin/{resource}/{{id}}/moderate','post','moderate_'+resource,obj({'action':enum('APPROVE','REJECT','HIDE','RESTORE'),'reason':S}),ACK,202,scope='community:admin',version=True,idem=True)
op('community','/internal/v1/ratings/batch','post','ratingsBatch',IDS,batch(RATING),scope='community:ratings:read')
op('community','/internal/v1/ratings/snapshot','get','ratingSnapshot',response=page(RATING),scope='community:ratings:read')
# Trip parent version/owner governs nested modifications.
TRIP_SEED_ITEM = obj({'place_id':U,'duration_minutes':{'type':'integer','minimum':0,'maximum':1440},'planned_start':NULLABLE_TIME,'activity_type':ACTIVITY_TYPE,'note':{'type':'string','minLength':0,'maxLength':1024}}, ['place_id'])
TRIP_SEED_DAY = obj({'date':D,'day_offset':{'type':'integer','minimum':0,'maximum':59},'start_time':TIME,'items':arr(TRIP_SEED_ITEM, 100)}, [])
TRIP_CREATE = obj({**{k:v for k,v in TRIP['properties'].items() if k in ['name','start_date','end_date','timezone','currency','budget','default_transport_mode']},'days':arr(TRIP_SEED_DAY, 60)}, ['name','start_date','end_date','timezone','currency'])
SKIPPED_PLACE = obj({'place_id':U,'name':{'type':'string','minLength':0,'maxLength':1024}})
TRIP_CREATE_RESPONSE = obj({**TRIP['properties'],'requested_count':{'type':'integer','minimum':0},'added_count':{'type':'integer','minimum':0},'skipped_places':arr(SKIPPED_PLACE, 500)}, TRIP['required'])
op('trip','/api/v1/me/trips','get','listTrips',response=page(TRIP))
op('trip','/api/v1/me/trips','post','createTrip',TRIP_CREATE,TRIP_CREATE_RESPONSE,201,idem=True)
TRIP_PATCH = patch(TRIP, ['trip_id', 'owner_id', 'state'])
TRIP_PATCH['properties']['out_of_range_policy'] = enum('MOVE_TO_LAST_DAY', 'DELETE_ITEMS')
for method in ['get','patch','delete']:
    op('trip','/api/v1/trips/{trip_id}',method,method+'Trip',TRIP_PATCH if method=='patch' else None,TRIP if method!='delete' else None,204 if method=='delete' else 200,version=method!='get',idem=method!='get')
op('trip','/api/v1/trips/{trip_id}/state','put','tripState',obj({'state':TRIP['properties']['state']}),TRIP,version=True)
crud('trip','/api/v1/trips/{trip_id}/destinations',SEGMENT,'segment_id')
crud('trip','/api/v1/trips/{trip_id}/days',DAY,'day_id')
ITEM_CREATE = obj({'place_id':U,'note':S,'duration_minutes':{'type':'integer','minimum':0},'planned_start':NULLABLE_TIME,'activity_type':ACTIVITY_TYPE,'locked':B,'recommendation_request_id':{'type':['string','null'],'format':'uuid'}}, ['place_id','note','duration_minutes','locked','recommendation_request_id'])
crud('trip','/api/v1/trips/{trip_id}/days/{day_id}/items',ITEM,'item_id',ITEM_CREATE)
op('trip','/api/v1/trips/{trip_id}/days/{day_id}/items/order','put','orderTripItems',obj({'item_ids':dict(arr(U),uniqueItems=True)}),ACK,version=True)
crud('trip','/api/v1/trips/{trip_id}/transfers',TRANSFER,'transfer_id',obj({'from_item_id':U,'to_item_id':U,'mode':enum('WALK','DRIVE','MOTORBIKE','BICYCLE')}))
op('trip','/api/v1/trips/{trip_id}/route-estimates','post','estimateRoute',obj({'from_item_id':U,'to_item_id':U,'mode':enum('WALK','DRIVE','MOTORBIKE','BICYCLE')}),TRANSFER)
op('trip','/api/v1/trips/{trip_id}/snapshots/refresh','post','refreshSnapshots',obj({'item_ids':arr(U)}),ACK,202,version=True,idem=True)
op('trip','/api/v1/trips/{trip_id}/festivals','get','listTripFestivals',response=TRIP_FESTIVAL_LIST,scope='trip:read')
op('trip','/api/v1/trips/{trip_id}/festivals/{match_id}/add-to-itinerary','post','addTripFestivalToItinerary',request=TRIP_FESTIVAL_ADD,response=ITEM,code=201,scope='trip:write',version=True,idem=True)
op('trip','/api/v1/trips/{trip_id}/festivals/{match_id}/dismiss','post','dismissTripFestival',request=TRIP_FESTIVAL_DISMISS,response=TRIP_FESTIVAL_MATCH,code=200,scope='trip:write',version=True,idem=True)
# Ingestion admin-only durable workflow; never accepts plaintext connector secrets.
crud('ingestion','/api/v1/admin/data-sources',SOURCE,'source_id',obj({'name':S,'uri':{'type':'string','format':'uri'},'secret_reference':S,'license_version':S,'allow_storage':B,'allow_training':B}))
op('ingestion','/api/v1/admin/data-sources/{source_id}/policy','patch','updateSourcePolicy',patch(POLICY,['source_id','source_version']),POLICY,version=True)
op('ingestion','/api/v1/admin/data-sources/{source_id}/import-jobs','post','createImportJob',obj({'mode':enum('FULL','INCREMENTAL','REPLAY')}),JOB,202,idem=True)
op('ingestion','/api/v1/admin/import-jobs/{job_id}','get','getImportJob',response=JOB)
for resource,model in [('items',IMPORT_ITEM),('errors',obj({'item_id':U,'error_code':S,'message':S})),('candidates',PLACE)]:
    op('ingestion',f'/api/v1/admin/import-jobs/{{job_id}}/{resource}','get','import_'+resource,response=page(model))
for action in ['retry','cancel']: op('ingestion',f'/api/v1/admin/import-jobs/{{job_id}}/{action}','post',action+'Import',response=JOB,code=202,version=True,idem=True)
op('ingestion','/api/v1/admin/import-items/{item_id}/decision','post','importDecision',obj({'action':enum('MATCH','CREATE','REJECT'),'place_id':{'type':['string','null'],'format':'uuid'},'reason':S}),IMPORT_ITEM,version=True,idem=True)
op('ingestion','/internal/v1/sources/{source_id}/policy','get','sourcePolicy',response=POLICY,scope='ingestion:policy:read')
op('ingestion','/internal/v1/sources/policies/batch','post','sourcePolicyBatch',IDS,batch(POLICY),scope='ingestion:policy:read')
op('ingestion','/internal/v1/source-links','post','sourceLinks',obj({'source_id':U,'external_ids':arr(S)}),batch(obj({'source_id':U,'external_id':S,'place_id':U})),scope='ingestion:links:read')
# Intelligence Basic first, ML endpoints are contract-only until Basic acceptance.
op('intelligence','/api/v1/recommendations','post','recommend',RECOMMEND_REQUEST,RECOMMEND_RESPONSE,scope='recommendation:read',public=True)
op('intelligence','/api/v1/interactions/batch','post','recordInteractions',obj({'items':dict(arr(INTERACTION),minItems=1),'analytics_consent':{'const':True},'consent_version':V}),obj({'accepted_ids':arr(U),'errors':arr(obj({'event_id':U,'code':S}))}),202,public=True)
op('intelligence','/api/v1/me/interactions','get','myInteractions',response=page(INTERACTION))
op('intelligence','/api/v1/me/interactions','delete','deleteHistory',response=ACK,code=202,idem=True)
op('intelligence','/api/v1/admin/datasets','post','buildDataset',obj({'source_ids':arr(U),'feature_schema_version':V,'criteria':obj({'start':T,'end':T})}),DATASET,202,idem=True)
op('intelligence','/api/v1/admin/datasets/{dataset_id}','get','getDataset',response=DATASET)
op('intelligence','/api/v1/admin/training-jobs','post','startTraining',obj({'dataset_id':U,'seed':{'type':'integer','minimum':0},'code_revision':S}),TRAIN,202,idem=True)
op('intelligence','/api/v1/admin/training-jobs/{job_id}','get','getTraining',response=TRAIN)
op('intelligence','/api/v1/admin/training-jobs/{job_id}/cancel','post','cancelTraining',response=TRAIN,code=202,version=True)
op('intelligence','/api/v1/admin/models','get','listModels',response=page(MODEL))
op('intelligence','/api/v1/admin/models/{model_id}/metrics','get','modelMetrics',response=MODEL['properties']['metrics'])
for action in ['validate','deploy','rollback']:
    op('intelligence',f'/api/v1/admin/models/{{model_id}}/{action}','post',action+'Model',obj({'reason':S}),ACK,202,version=True,idem=True)

messages={}
def event(name,producer,consumers,payload,aggregate,command=False):
    fields={'event_id':U,'event_type':{'const':name},'schema_version':{'const':1},'aggregate_type':{'const':aggregate},'aggregate_id':U,'aggregate_version':V,'occurred_at':T,'producer':enum(*producer) if isinstance(producer,list) else {'const':producer},'correlation_id':U,'causation_id':{'type':['string','null'],'format':'uuid'},'traceparent':{'type':'string','pattern':'^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$'},'payload':payload}
    schema=obj(fields); schema['$schema']='https://json-schema.org/draft/2020-12/schema'
    messages[name]={'schema':schema,'producer':producer,'consumers':consumers,'kind':'command' if command else 'event','example':sample(schema)}
    example=messages[name]['example']
    example['event_id']=str(uuid.uuid5(uuid.NAMESPACE_URL,'smarttravel-fixture:'+name))
    aggregate_key={'place':'place_id','user':'user_id','preferences':'user_id','rating':'place_id','trip':'trip_id','source':'source_id','contribution':'contribution_id','deletion':'deletion_request_id','claim':'claim_id','import':'command_id','model':'model_version_id','review_report':'report_id','festival':'festival_id'}.get(aggregate)
    example['aggregate_id']=example['payload'].get(aggregate_key,example['event_id'])
    example['traceparent']='00-'+'a'*32+'-'+'b'*16+'-01'

event('identity.user.registered.v1','identity',['identity'],obj({'user_id':U,'display_name':S}),'user')
event('identity.user.status-changed.v1','identity',[s for s in SERVICES if s!='identity'],STATUS,'user')
event('identity.preferences.changed.v1','identity',['intelligence'],obj({'user_id':U,**PREF['properties']}),'preferences')
event('identity.user.deletion-requested.v1','identity',[s for s in SERVICES if s!='identity'],obj({'deletion_request_id':U,'user_id':U,'policy_version':V}),'deletion')
event('domain.user-data-deleted.v1',[s for s in SERVICES if s!='identity'],['identity'],obj({'deletion_request_id':U,'service':enum(*[s for s in SERVICES if s!='identity']),'status':enum('COMPLETED','FAILED'),'artifact_handling':S}),'deletion')
event('catalog.place.upserted.v1','catalog',['community','trip','intelligence'],PLACE_EVENT,'place')
PRICING_UNIT_NULLABLE = {'type': ['string', 'null'], 'enum': ['PER_ITEM', 'PER_PERSON', 'PER_TICKET', 'PER_VISIT', 'PER_NIGHT', None]}
PRICING_ITEM = obj({
    'offering_id': {'type': ['string', 'null'], 'format': 'uuid'},
    'is_primary': B,
    'price_min': {'type': ['number', 'null'], 'minimum': 0},
    'price_max': {'type': ['number', 'null'], 'minimum': 0},
    'price_unit': PRICING_UNIT_NULLABLE,
    'price_status': enum('VERIFIED', 'FREE'),
    'source_url': {'type': ['string', 'null'], 'maxLength': 1024},
    'verified_at': {'type': ['string', 'null'], 'format': 'date-time'},
})
PLACE_PRICING_EVENT = obj({'place_id': U, 'pricing_version': V, 'currency': enum('VND'), 'items': arr(PRICING_ITEM, 100)})
event('catalog.place.pricing.changed.v1','catalog',['intelligence'],PLACE_PRICING_EVENT,'place')
messages['catalog.place.pricing.changed.v1']['example']['payload']['items'] = [{
    'offering_id': None,
    'is_primary': True,
    'price_min': 50000,
    'price_max': 150000,
    'price_unit': 'PER_ITEM',
    'price_status': 'VERIFIED',
    'source_url': 'https://example.invalid/menu',
    'verified_at': '2026-10-08T00:00:00Z',
}]
event('catalog.place.visibility-changed.v1','catalog',['community','trip','intelligence'],obj({'place_id':U,'status':enum('PUBLISHED','HIDDEN','ARCHIVED'),'version':V}),'place')
event('catalog.destination.changed.v1','catalog',['trip','intelligence'],DEST,'destination')
event('catalog.category.changed.v1','catalog',['identity','intelligence'],obj({'category_id':U,'name':S,'active':B,'version':V}),'category')
event('community.rating-summary.changed.v1','community',['catalog','intelligence'],RATING,'rating')
event('community.review.changed.v1','community',['intelligence','identity'],obj({'review_id':U,'user_id':U,'place_id':U,'previous_status':{'type':['string','null'],'enum':[None,'PENDING','APPROVED','REJECTED','HIDDEN','DELETED']},'status':REVIEW['properties']['status'],'version':V,'change_kind':enum('CREATED','UPDATED','MODERATED','DELETED')}),'review')
event('community.review.reported.v1','community',['identity'],obj({'report_id':U,'review_id':U,'place_id':U,'version':V,'status':enum('OPEN')}),'review_report')
event('community.favorite.changed.v1','community',['intelligence'],obj({'user_id':U,'place_id':U,'action':enum('ADDED','REMOVED'),'occurred_at':T}),'favorite')
event('community.contribution.apply-requested.v1','community',['catalog'],obj({'command_id':U,'contribution_id':U,'approved_by':U,'type':enum('ADD','EDIT'),'target_id':{'type':['string','null'],'format':'uuid'},'expected_version':{'type':'integer','minimum':0},'fields':FIELDS}),'contribution',True)
for result in ['applied','rejected']:
    payload={'command_id':U,'contribution_id':U}
    payload.update({'place_id':U,'version':V} if result=='applied' else {'error_code':S,'reason':S})
    event(f'catalog.contribution.{result}.v1','catalog',['community','identity'],obj(payload),'contribution')
event('catalog.business-claim.reviewed.v1','catalog',['identity'],CLAIM,'claim')
event('trip.item.added.v1','trip',['intelligence'],obj({'item_id':U,'trip_id':U,'user_id':U,'place_id':U,'recommendation_request_id':{'type':['string','null'],'format':'uuid'}}),'trip')
event('trip.changed.v1','trip',['identity'],obj({'trip_id':U,'user_id':U,'change_kind':enum('CREATED','UPDATED','DELETED','STATE_CHANGED'),'version':V}),'trip')
event('ingestion.place.upsert-requested.v1','ingestion',['catalog'],obj({'command_id':U,'source_id':U,'external_id':S,'source_version':V,'source_hash':{'type':'string','pattern':'^[a-f0-9]{64}$'},'proposed_place_id':U,'normalized':FIELDS,'expected_catalog_version':{'type':'integer','minimum':0}}),'import',True)
for result in ['applied','rejected']:
    payload={'command_id':U,'source_id':U}
    payload.update({'place_id':U,'catalog_version':V} if result=='applied' else {'error_code':S,'reason':S})
    event(f'catalog.place-import.{result}.v1','catalog',['ingestion'],obj(payload),'import')
event('ingestion.source-policy.changed.v1','ingestion',['catalog','intelligence'],POLICY,'source')
event('intelligence.model.deployed.v1','intelligence',['identity'],obj({'use_case':enum('PLACE_RECOMMENDATION'),'model_version_id':U,'deployment_id':U,'reason':S}),'model')
FESTIVAL_DEST_REF = obj({'destination_id': U, 'match_confidence': enum('CONFIRMED', 'NEEDS_VERIFICATION')})
FESTIVAL_SCHED_EVENT = obj({'schedule_id': U, 'starts_at': T, 'ends_at': T, 'status': enum('ACTIVE', 'CANCELLED')})
FESTIVAL_CHANGED_PAYLOAD = obj({
    'festival_id': U,
    'version': V,
    'change_kind': enum('PUBLISHED', 'UPDATED', 'CANCELLED', 'HIDDEN', 'ARCHIVED'),
    'name': S,
    'status': enum('PUBLISHED', 'CANCELLED', 'HIDDEN', 'ARCHIVED'),
    'cancel_reason': NULLABLE_TEXT,
    'place_id': NULLABLE_UUID,
    'place_name': NULLABLE_TEXT,
    'schedules': arr(FESTIVAL_SCHED_EVENT, 100),
    'previous_destination_ids': arr(U, 100),
    'current_destinations': arr(FESTIVAL_DEST_REF, 100),
})
event('catalog.festival.changed.v1', 'catalog', ['trip'], FESTIVAL_CHANGED_PAYLOAD, 'festival')
messages['catalog.festival.changed.v1']['example']['payload']['schedules'] = [{
    'schedule_id': str(uuid.uuid5(uuid.NAMESPACE_URL, 'smarttravel-fixture:festival-sched-1')),
    'starts_at': '2027-01-05T00:00:00Z',
    'ends_at': '2027-01-05T08:00:00Z',
    'status': 'ACTIVE',
}]
messages['catalog.festival.changed.v1']['example']['payload']['current_destinations'] = [{
    'destination_id': str(uuid.uuid5(uuid.NAMESPACE_URL, 'smarttravel-fixture:festival-dest-1')),
    'match_confidence': 'CONFIRMED',
}]
TRIP_FESTIVAL_NOTIF_PAYLOAD = obj({
    'trip_id': U,
    'user_id': U,
    'festival_id': U,
    'festival_version': V,
    'notification_kind': enum('MATCHED', 'UPDATED', 'CANCELLED_ADDED_ITEM'),
    'source_event_id': U,
    'destination_name': S,
    'festival_name': S,
    'matched_from': T,
    'matched_until': T,
})
event('trip.festival.notification.requested.v1', 'trip', ['identity'], TRIP_FESTIVAL_NOTIF_PAYLOAD, 'trip')
messages['trip.festival.notification.requested.v1']['example']['payload']['matched_from'] = '2027-01-05T00:00:00Z'
messages['trip.festival.notification.requested.v1']['example']['payload']['matched_until'] = '2027-01-05T02:00:00Z'

def write():
    def save(path,value):
        path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    for s in SERVICES:
        save(ROOT/'openapi'/f'{s}.yaml',specs[s])
        save(ROOT/'fixtures'/f'{s}.http.json',examples[s])
    for name,data in messages.items():
        save(ROOT/'events'/f'{name}.schema.json',data['schema'])
        save(ROOT/'fixtures/events'/f'{name}.json',data['example'])
    save(ROOT/'registry.json',{'revision':'1.0.0-candidate','services':SERVICES,'messages':{n:{k:v for k,v in d.items() if k not in ['schema','example']} for n,d in messages.items()},'http_operations':{s:list(examples[s]) for s in SERVICES}})
    print(f'Generated candidate: {sum(len(x) for x in examples.values())} HTTP operations, {len(messages)} messages; human approval not implied.')

if __name__=='__main__':
    parser=argparse.ArgumentParser(); parser.add_argument('--write',action='store_true'); args=parser.parse_args()
    if not args.write: parser.error('--write required to replace generated drafts intentionally')
    write()
