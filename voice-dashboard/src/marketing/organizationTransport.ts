// Native Studio uses same-origin fetch throughout its forms. An organization document
// has a single immutable Studio target, including delayed effects and dialog portals.
type Target = {slug:string;actor:string;display:string};
let target:Target|undefined;
export const studioMember = () => target?.display;

export function bindStudio(next:Target|undefined) {
  if(target && (target.slug!==next?.slug || target.actor!==next?.actor)){
    // Never retarget an in-flight editor or its cached data to another organization.
    location.replace('/?core_view=organization');
    return false;
  }
  target=next;
  return true;
}

export function installOrganizationTransport(){
  const original=window.fetch;
  window.fetch=async (input,init)=>{
    const url=new URL(input instanceof Request?input.url:String(input),location.href);
    if(url.origin!==location.origin || !url.pathname.startsWith('/voice-api/'))return original(input,init);
    if(url.pathname.startsWith('/voice-api/api/local-org/'))return original(input,init);
    const scope=target;
    const path=url.pathname.slice('/voice-api/api/'.length);
    if(!scope || !/^(studio\/(native-|historical-validation)|user-appearance)/.test(path)){
      return Response.json({success:false,code:'ORGANIZATION_ACCESS_REQUIRED'},{status:403});
    }
    const request=new Request(input,init);
    const headers=new Headers(request.headers);
    headers.delete('X-CSRF-Token');
    headers.set('X-Core-Organization','local');
    url.pathname='/voice-api/api/local-org/native/'+encodeURIComponent(scope.slug)+'/'+scope.actor+'/'+path;
    return original(url,{headers,method:request.method,signal:request.signal,cache:'no-store',
      credentials:'same-origin',redirect:'error',body:request.body?await request.blob():undefined});
  };
  return ()=>{window.fetch=original};
}
