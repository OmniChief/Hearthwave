import { db, enrichTitleMetadata, getTmdbReadToken, getTmdbRequestRate, saveTmdbRating, saveTmdbTrendingRanks, tmdbTokenConfigured } from './db.ts';
import { lookupLocalFilm } from './local-films.ts';
import { fetchGameArtwork, clearGameArtworkCache } from './games.ts';
import { ProviderError } from './adapters/network.ts';
import { fetchTmdbRating, fetchTmdbWeeklyTrending, TmdbError } from './tmdb.ts';

export type MetadataKind='film'|'game'|'tmdb';
export interface MetadataJob {
  kind:MetadataKind; phase:'running'|'cancelling'|'completed'|'cancelled'|'error';
  total:number; processed:number; matched:number; missed:number; failed:number; current:string;
  started:number; finished:number; error:string; cancelRequested:boolean;
}
let job:MetadataJob|null=null;
export const metadataStatus=()=>job;
export const metadataBusy=()=>job?.phase==='running'||job?.phase==='cancelling';
export function cancelMetadata(){if(metadataBusy()&&job){job.cancelRequested=true;job.phase='cancelling';}}
let metadataSchemaReady=false;
function ensureMetadataSchema(){if(metadataSchemaReady)return;db.exec("CREATE TABLE IF NOT EXISTS manual_metadata_attempts(title_id INTEGER PRIMARY KEY REFERENCES titles(id) ON DELETE CASCADE,attempted INTEGER NOT NULL)");metadataSchemaReady=true;}
type Candidate={id:number;title:string;year:number|null;artwork:string;description:string;path:string};
type TmdbCandidate={id:number;title:string;kind:'film'|'series';tmdb_id:string};
const wait=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function runTmdbRatingBatch(j:MetadataJob,retry:boolean,limit:number):Promise<void>{
  j.current='Fetching TMDB weekly trending list';
  const trending=await fetchTmdbWeeklyTrending(getTmdbReadToken(),getTmdbRequestRate());
  saveTmdbTrendingRanks(trending);
  const rows=db.prepare(retry
    ?"SELECT id,title,kind,tmdb_id FROM titles WHERE kind IN ('film','series') AND tmdb_id<>'' ORDER BY COALESCE(tmdb_rating_checked_at,0),id LIMIT ?"
    :"SELECT id,title,kind,tmdb_id FROM titles WHERE kind IN ('film','series') AND tmdb_id<>'' AND tmdb_rating_checked_at IS NULL ORDER BY id LIMIT ?")
    .all(limit) as TmdbCandidate[];
  j.total=rows.length;
  if(!rows.length)return;
  const token=getTmdbReadToken();
  let cursor=0,rate=getTmdbRequestRate(),nextStart=Date.now(),consecutiveMinimumRateLimits=0,fatal=false;
  const pace=async()=>{
    const slot=Math.max(Date.now(),nextStart);
    nextStart=slot+Math.ceil(1000/rate);
    if(slot>Date.now())await wait(slot-Date.now());
  };
  const worker=async()=>{
    while(!j.cancelRequested&&!fatal){
      const index=cursor++;if(index>=rows.length)return;
      const row=rows[index];j.current=row.title;
      let rating:number|null=null,finished=false,succeeded=false;
      while(!finished&&!j.cancelRequested&&!fatal){
        await pace();
        try{rating=await fetchTmdbRating(row.kind,row.tmdb_id,token);finished=true;succeeded=true;consecutiveMinimumRateLimits=0;}
        catch(error){
          if(error instanceof TmdbError&&error.status===429){
            if(rate>1){rate=Math.max(1,Math.floor(rate/2));j.error=`TMDB rate-limited the scan; reducing to ${rate} requests per second and retrying.`;continue;}
            if(++consecutiveMinimumRateLimits<2){await wait(1000);continue;}
          }
          j.failed++;j.error=error instanceof Error?error.message.slice(0,250):'TMDB lookup failed.';
          if(error instanceof TmdbError&&[401,429].includes(error.status)||j.failed>=3){fatal=true;j.phase='error';return;}
          finished=true;
        }
      }
      if(j.cancelRequested||fatal)return;
      if(j.error.startsWith('TMDB rate-limited'))j.error='';
      if(succeeded&&rating!==null){saveTmdbRating(row.id,rating);j.matched++;}
      else if(succeeded){saveTmdbRating(row.id,null);j.missed++;}
      j.processed++;
    }
  };
  await Promise.all(Array.from({length:Math.min(rate,rows.length)},()=>worker()));
}
const candidateSql=(kind:MetadataKind,retry:boolean)=>" FROM titles t WHERE t.kind=? AND "+
  (kind==='film'?"(COALESCE(t.artwork,'')='' OR COALESCE(t.description,'')='')":"COALESCE(t.artwork,'')=''")+
  " AND EXISTS(SELECT 1 FROM variants v JOIN sources s ON s.id=v.source_id WHERE v.title_id=t.id AND s.type='folder')"+
  (retry?'':" AND NOT EXISTS(SELECT 1 FROM manual_metadata_attempts a WHERE a.title_id=t.id AND a.attempted>?)");
export function startMetadata(kind:MetadataKind,retry=false,limit=500):MetadataJob{
  if(metadataBusy())throw new Error('A metadata job is already running.');
  if(kind==='tmdb'&&!tmdbTokenConfigured())throw new Error('Save a TMDB read token in Settings → System first.');
  ensureMetadataSchema();
  const since=Date.now()-86400000,params=retry?[kind]:[kind,since];
  const where=kind==='tmdb'?" FROM titles t WHERE t.kind IN ('film','series') AND t.tmdb_id<>'' AND (?=1 OR t.tmdb_rating_checked_at IS NULL) AND t.id>?":candidateSql(kind,retry);
  const total=kind==='tmdb'?Math.min(limit,Number(db.prepare("SELECT COUNT(*) AS n FROM titles t WHERE t.kind IN ('film','series') AND t.tmdb_id<>'' AND (?=1 OR t.tmdb_rating_checked_at IS NULL)").get(retry?1:0)?.n||0)):Math.min(limit,Number(db.prepare('SELECT COUNT(*) AS n'+where).get(...params)?.n||0));
  const j:MetadataJob={kind,phase:'running',total,processed:0,matched:0,missed:0,failed:0,current:'',started:Date.now(),finished:0,error:'',cancelRequested:false};
  job=j;
  void (async()=>{
    if(kind==='tmdb'){
      try{await runTmdbRatingBatch(j,retry,limit);if(j.phase!=='error')j.phase=j.cancelRequested?'cancelled':'completed';}
      catch(e){j.phase='error';j.error=e instanceof Error?e.message.slice(0,250):'TMDB rating refresh failed.';}
      finally{j.current='';j.finished=Date.now();}
      return;
    }
    // Keep only one candidate and one external request chain in flight.
    const next=kind==='tmdb'?retry?db.prepare("SELECT t.id,t.title,t.kind,t.tmdb_id FROM titles t WHERE t.kind IN ('film','series') AND t.tmdb_id<>'' ORDER BY COALESCE(t.tmdb_rating_checked_at,0),t.id LIMIT 1"):db.prepare("SELECT t.id,t.title,t.kind,t.tmdb_id FROM titles t WHERE t.kind IN ('film','series') AND t.tmdb_id<>'' AND t.tmdb_rating_checked_at IS NULL AND t.id>? ORDER BY t.id LIMIT 1"):db.prepare("SELECT t.id,t.title,t.year,t.artwork,t.description,(SELECT v.source_ref FROM variants v JOIN sources s ON s.id=v.source_id WHERE v.title_id=t.id AND s.type='folder' ORDER BY v.id LIMIT 1) AS path"+where+" AND t.id>? ORDER BY t.id LIMIT 1");
    const attempted=db.prepare('INSERT INTO manual_metadata_attempts(title_id,attempted) VALUES(?,?) ON CONFLICT(title_id) DO UPDATE SET attempted=excluded.attempted');
    const updateGame=db.prepare("UPDATE titles SET artwork=? WHERE id=? AND kind='game' AND COALESCE(artwork,'')=''");
    let cursor=0;
    try{
      while(j.processed<j.total&&!j.cancelRequested){
        const row=(kind==='tmdb'?retry?next.get():next.get(cursor):next.get(...params,cursor)) as (Candidate&{kind?:'film'|'series';tmdb_id?:string})|undefined;
        if(!row)break;
        cursor=row.id;j.current=row.title;
        try{
          let matched=false;
          if(kind==='tmdb'){
            const rating=await fetchTmdbRating(row.kind!,row.tmdb_id!,getTmdbReadToken());
            saveTmdbRating(row.id,rating);matched=rating!==null;
          }else if(kind==='game'){
            const cover=await fetchGameArtwork(row.path);
            if(cover)matched=!!updateGame.run(cover,row.id).changes;
          }else{
            const info=await lookupLocalFilm(row.title,row.year);
            if(info){
              if(row.artwork)delete info.artwork;
              if(row.description)delete info.description;
              matched=enrichTitleMetadata(row.id,info);
            }
          }
          if(kind!=='tmdb')attempted.run(row.id,Date.now());
          if(matched)j.matched++;else j.missed++;
        }catch(e){
          j.failed++;
          j.error=e instanceof Error?e.message.slice(0,250):'Metadata lookup failed.';
          if((e instanceof ProviderError||e instanceof TmdbError)&&e.status===429){j.processed++;j.phase='error';break;}
          if(e instanceof TmdbError&&e.status===401){j.processed++;j.phase='error';break;}
          // Stop rather than hammer a failed external service.
          if(j.failed>=3){j.processed++;j.phase='error';break;}
        }
        j.processed++;
        if(!j.cancelRequested&&j.processed<j.total)await new Promise<void>(r=>setTimeout(r,kind==='film'?1000:kind==='tmdb'?Math.ceil(1000/getTmdbRequestRate()):100));
      }
      if(j.phase!=='error')j.phase=j.cancelRequested?'cancelled':'completed';
    }catch(e){j.phase='error';j.error=e instanceof Error?e.message.slice(0,250):'Metadata job failed.';}
    finally{j.current='';j.finished=Date.now();clearGameArtworkCache();}
  })();
  return j;
}
