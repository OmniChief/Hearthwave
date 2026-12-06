export class TmdbError extends Error {
  readonly status:number;
  constructor(message:string,status=502){super(message);this.status=status;}
}

export async function fetchTmdbRating(kind:'film'|'series',tmdbId:string,token:string):Promise<number|null>{
  if(!/^[1-9]\d{0,11}$/.test(tmdbId))return null;
  const category=kind==='film'?'movie':'tv';
  let response:Response|undefined;
  for(let attempt=0;attempt<4;attempt++){
    try{response=await fetch(`https://api.themoviedb.org/3/${category}/${tmdbId}`,{headers:{Authorization:`Bearer ${token}`,Accept:'application/json'},signal:AbortSignal.timeout(12000)});}
    catch{throw new TmdbError('TMDB could not be reached. Check NAS internet access.');}
    if(response.status!==429)break;
    if(attempt===3)throw new TmdbError('TMDB rate limit reached after retrying. Wait before refreshing ratings.',429);
    const retryHeader=response.headers.get('retry-after')||'';
    const retrySeconds=Number(retryHeader),retryDate=Date.parse(retryHeader);
    const delay=Number.isFinite(retrySeconds)&&retrySeconds>0?Math.min(60000,retrySeconds*1000):Number.isFinite(retryDate)?Math.max(250,Math.min(60000,retryDate-Date.now())):1000*2**attempt;
    await response.body?.cancel();
    await new Promise<void>(resolve=>setTimeout(resolve,delay));
  }
  if(!response)throw new TmdbError('TMDB did not return a response.');
  if(response.status===404)return null;
  if(response.status===401)throw new TmdbError('TMDB rejected the read token. Check it in Settings → System.',401);
  if(response.status===429)throw new TmdbError('TMDB rate limit reached. Wait before refreshing ratings.',429);
  if(!response.ok)throw new TmdbError(`TMDB returned HTTP ${response.status}.`);
  const data=await response.json() as {vote_average?:unknown;vote_count?:unknown};
  const rating=Number(data.vote_average),votes=Number(data.vote_count);
  return Number.isFinite(rating)&&rating>0&&rating<=10&&Number.isFinite(votes)&&votes>0?Math.round(rating*10)/10:null;
}
