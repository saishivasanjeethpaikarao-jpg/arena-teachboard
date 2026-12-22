import { generateAiLecturePlan, lectureAiProviders } from '../server/lectureAi.js';
const slides=[{page:1,text:'Harappa 1921'},{page:2,text:'Mohenjodaro 1922'}];
let calls=[];
const mockFetch=async(url,opts)=>{
  calls.push(url);
  if(url.includes('groq.com')) return {ok:false,status:429,json:async()=>({})};
  return {ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({points:['AI slide 1 script','AI slide 2 script']})}}]})};
};
const env={TEACHBOARD_GROQ_API_KEY:'test-groq',TEACHBOARD_NVIDIA_API_KEY:'test-nvidia'};
console.log('providers',lectureAiProviders(env).map(p=>p.name+':'+p.model).join(' -> '));
const r=await generateAiLecturePlan({slides,env,fetchFn:mockFetch});
console.log('fallback result',r.provider,r.points.length,'calls',calls.length);
const none=await generateAiLecturePlan({slides,env:{},fetchFn:mockFetch});
console.log('no-key result',none);
if(r.provider!=='nvidia'||none!==null) process.exit(1);
console.log('AI MOCK PASS: Groq fail -> Nvidia NIM success; no key -> null (Smart Plan fallback)');
