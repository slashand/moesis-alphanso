export type Frame = {width:number; height:number; data:Uint8Array|Uint8ClampedArray}
export type Source = Frame | {width:number; height:number; getContext(name:'2d'): {getImageData(x:number,y:number,w:number,h:number):Frame}|null}
export type Confidence='high'|'medium'|'low'|'unknown'
export type Rect={x:number;y:number;width:number;height:number}
export type Bucket={px:number;count:number}
export type Profile={
 schema:'alphanso.visual/1'; width:number; height:number; theme:'light'|'dark'|'mixed'|'unknown'; confidence:Confidence
 colors:{hex:string;pct:number}[];regions:(Rect & {color:string;fill:number})[]
 split:{leftPct:number;rightPct:number;confidence:Confidence}|null
 grids:{columns:number;rows:number;count:number;cellWidth:number;cellHeight:number;gapX:number|null;gapY:number|null;confidence:Confidence}[]
 gaps:Bucket[];bands:{position:'top'|'bottom';height:number}[];aligned:{axis:'x'|'y';px:number;count:number}[]
 type:{lines:number;heights:Bucket[];pitch:Bucket[];confidence:Confidence}
}
/** Structural observations are local estimates from the selected pixels and are omitted from exported profiles. */
export type Analysis=Profile & {opaquePct:number;edges:{x:string[];y:string[]};notes:string[];structure?:string[]}
export type Review={analysis:Analysis;text:string;profile:Profile;css:string}
export type Comparison={verdict:'changed'|'inconclusive'|'within tolerances';checks:{label:string;reference:string;actual:string;status:'match'|'changed'|'unknown'}[]}
export type PixelResult={comparable:false;reason:string}|{comparable:true;tolerance:number;pixels:number;pct:number;bounds:Rect|null}
export type Stats={analysis:Analysis;colors:string[];x:string[];y:string[]}
export interface VisualTools {
 readonly version:'alphanso.visual/1'
 analyze(frame:Frame):Analysis
 review(source:Source,intent?:string):Review
 brief(measurements:Profile,intent?:string):string
 tokens(measurements:Profile):string
 profile(measurements:Profile):Profile
 readProfile(text:string):Profile
 compare(reference:Profile,candidate:Profile):Comparison
 diff(reference:Frame,candidate:Frame,tolerance?:number):PixelResult
 dimensions(bytes:Uint8Array,extension:string):[number,number]
 cropRect(a:{x:number;y:number},b:{x:number;y:number},width:number,height:number):[number,number,number,number]|null
 measure(frame:Frame):Stats
 describe(stats:Stats|Analysis,width:number,height:number,intent?:string):string
}
export function visualTools():VisualTools
declare const visual:VisualTools
export default visual
