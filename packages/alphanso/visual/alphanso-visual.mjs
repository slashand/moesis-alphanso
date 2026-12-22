/* Alphanso local visual analysis 1.0 | pure JS | no network, DOM or storage */
function visualTools(){
  'use strict'
  const version='alphanso.visual/1'
  const round=n=>Math.round(n*10)/10
  const hex=rgb=>'#'+rgb.map(v=>Math.round(v).toString(16).padStart(2,'0')).join('')
  const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16))
  const dist=(a,b)=>Math.max(...a.map((v,i)=>Math.abs(v-b[i])))
  const median=a=>{const s=a.slice().sort((x,y)=>x-y);return s.length?s[s.length>>1]:0}
  const near=(a,b,t)=>Math.abs(a-b)<=t
  function check(frame){
    const {width:w,height:h,data}=frame||{}
    if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>8192||h>8192||w*h>16000000||
      !ArrayBuffer.isView(data)||data.BYTES_PER_ELEMENT!==1||data.length!==w*h*4||
      !['[object Uint8Array]','[object Uint8ClampedArray]'].includes(Object.prototype.toString.call(data)))
      throw Error('Expected RGBA pixels, up to 16 megapixels and 8,192 px per side.')
  }
  function raster(frame){
    check(frame)
    const {width:W,height:H,data:src}=frame
    const scale=Math.min(1,1280/Math.max(W,H)),w=Math.max(1,Math.round(W*scale)),h=Math.max(1,Math.round(H*scale))
    const n=w*h,data=scale===1?src:new Uint8ClampedArray(n*4)
    if(scale<1){
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const a=4*(Math.floor((y+.5)*H/h)*W+Math.floor((x+.5)*W/w)),b=4*(y*w+x)
        for(let i=0;i<4;i++)data[b+i]=src[a+i]
      }
    }
    return {W,H,w,h,n,data,sx:W/w,sy:H/h}
  }
  function summarize(values,epsilon,limit=5){
    const groups=[]
    for(const v of values.sort((a,b)=>a-b)){
      let g=groups.at(-1)
      if(!g||v-g.first>epsilon){g={first:v,sum:0,n:0};groups.push(g)}
      g.n++;g.sum+=v
    }
    return groups.map(g=>({px:Math.round(g.sum/g.n),count:g.n})).sort((a,b)=>b.count-a.count||a.px-b.px).slice(0,limit)
  }
  function palette(r){
    const {w,h,data:d,n}=r
    const bins=new Map(),xs=new Uint32Array(w),ys=new Uint32Array(h)
    let count=0,dark=0,light=0
    for(let p=0;p<n;p++){
      const i=p*4
      if(d[i+3]<128)continue
      count++
      const x=p%w,y=p/w|0,a=d[i],b=d[i+1],c=d[i+2]
      const l=(a*54+b*183+c*19)/256
      if(l<=106)dark++
      if(l>=164)light++
      const key=(a>>4)*256+(b>>4)*16+(c>>4)
      let t=bins.get(key)
      if(!t){t=[0,0,0,0];bins.set(key,t)}
      t[0]+=a;t[1]+=b;t[2]+=c;t[3]++
      if(x&&d[i-1]>=128&&(Math.abs(a-d[i-4])>36||Math.abs(b-d[i-3])>36||Math.abs(c-d[i-2])>36))xs[x]++
      const j=i-4*w
      if(y&&d[j+3]>=128&&(Math.abs(a-d[j])>36||Math.abs(b-d[j+1])>36||Math.abs(c-d[j+2])>36))ys[y]++
    }
    function peaks(a,len){
      const res=[]
      for(let i=1;i<a.length;i++){
        if(a[i]<len*.26)continue
        const j=res.at(-1)
        if(i-j<Math.max(3,a.length*.02)){if(a[i]>a[j])res[res.length-1]=i}
        else res.push(i)
      }
      return res.sort((i,j)=>a[j]-a[i]).slice(0,10).sort((a,b)=>a-b).map(i=>Math.round(i/a.length*100)+'%')
    }
    const picks=[]
    for(const v of [...bins.values()].sort((a,b)=>b[3]-a[3]).slice(0,128)){
      const color=v.slice(0,3).map(x=>x/v[3])
      const existing=picks.find(p=>dist(p.rgb,color)<15)
      if(existing)existing.pixels+=v[3]
      else if(picks.length<8&&v[3]>=count*.001)picks.push({rgb:color,pixels:v[3]})
    }
    const theme=!count?'unknown':light/count>.56?'light':dark/count>.56?'dark':'mixed'
    return {theme,opaquePct:round(count*100/n),
      colors:picks.sort((a,b)=>b.pixels-a.pixels).map(p=>({hex:hex(p.rgb),pct:round(100*p.pixels/count)})),
      edges:{x:peaks(xs,h),y:peaks(ys,w)}}
  }
  // Four-connected flat fills, bounded by the seed color. Ignore small image noise.
  function components({w,h,n,data:d},tolerance=9,minFill=.70){
    const visited=new Uint8Array(n),q=new Int32Array(n),boxes=[],marks=[]
    let area=0,truncated=false
    for(let start=0;start<n;start++){
      if(visited[start]||d[4*start+3]<128)continue
      const a=d[4*start],b=d[4*start+1],c=d[4*start+2]
      let l=start%w,t=start/w|0,right=l,bottom=t,head=0,tail=1
      visited[start]=1;q[0]=start
      while(head<tail){
        const pos=q[head++],x=pos%w,y=pos/w|0
        if(x<l)l=x
        if(x>right)right=x
        if(y>bottom)bottom=y
        for(let dir=0;dir<4;dir++){
          if((dir===0&&x===0)||(dir===1&&x+1===w))continue
          const p=dir===0?pos-1:dir===1?pos+1:dir===2?pos-w:pos+w
          if(p<0||p>=n||visited[p])continue
          const k=p*4
          if(d[k+3]<128||Math.abs(d[k]-a)>tolerance||Math.abs(d[k+1]-b)>tolerance||Math.abs(d[k+2]-c)>tolerance)continue
          visited[p]=1;q[tail++]=p
        }
      }
      const width=right-l+1,height=bottom-t+1,rect=width*height,fill=tail/rect
      if(tail>=Math.max(32,n*.0005))area+=tail
      if(width>=Math.max(12,w*.035)&&height>=Math.max(8,h*.021)&&rect>=n*.001&&rect<n*.96&&fill>minFill){
        if(boxes.length<500)boxes.push({x:l,y:t,w:width,h:height,color:hex([a,b,c]),fill:round(fill)})
        else truncated=true
      }
      if(height>=5&&height<=Math.min(80,h*.16)&&width>=1&&width<height*1.6&&tail>=5&&fill>=.09&&
        (fill<.91||width<=height*.36)&&l>0&&t>0&&right<w-1&&bottom<h-1){
        if(marks.length<8000)marks.push({x:l,y:t,w:width,h:height,base:bottom,ink:(a*54+b*183+c*19)>>8})
        else truncated=true
      }
    }
    return {boxes,marks,flat:area/n,truncated}
  }
  // Group probable glyphs into shared baselines. Heights are ink bounds, never CSS font sizes.
  function typography(marks,r){
    const lines=[],runs=[]
    for(const g of marks.sort((a,b)=>a.base-b.base||a.x-b.x)){
      let run
      for(let i=runs.length-1;i>=0;i--){
        const row=runs[i]
        if(g.base-row.base>8)break
        if(near(g.base,row.base,Math.max(1,Math.round(.16*g.h)))&&near(g.ink,row.ink,38)&&
          g.h>=row.h*.57&&g.h<=row.h*1.72){run=row;break}
      }
      if(!run){run={base:g.base,h:g.h,ink:g.ink,glyphs:[]};runs.push(run)}
      run.glyphs.push(g)
    }
    for(const run of runs){
      let group=[]
      function flush(){
        if(group.length<4)return
        const start=group[0],end=group.at(-1),span=end.x+end.w-start.x,ink=median(group.map(b=>b.h))
        if(span<ink*2||group.every(b=>b.w===start.w&&b.h===start.h))return
        lines.push({x:start.x,y:run.base-ink+1,w:span,h:ink,base:run.base,count:group.length})
      }
      for(const g of run.glyphs.sort((a,b)=>a.x-b.x)){
        const last=group.at(-1)
        if(last&&(g.x-last.x-last.w>Math.max(4,run.h*1.05)||g.x<last.x+last.w-1)){flush();group=[]}
        group.push(g)
      }
      flush()
    }
    lines.sort((a,b)=>a.y-b.y||a.x-b.x)
    const deltas=[]
    for(let i=0;i<lines.length;i++){
      const a=lines[i]
      for(let j=i+1;j<lines.length;j++){
        const b=lines[j],gap=b.base-a.base
        if(gap>a.h*3.1)break
        if(gap>a.h&&near(a.x,b.x,4)&&near(a.h,b.h,2)){deltas.push(gap*r.sy);break}
      }
    }
    const heights=summarize(lines.map(m=>m.h*r.sy),Math.max(1,r.sy))
    const pitch=summarize(deltas,2*r.sy).filter(g=>g.count>=2)
    return {lines:lines.length,heights,pitch,confidence:lines.length>=4?'medium':lines.length?'low':'unknown'}
  }
  function layout(boxes,r){
    const {w,h,sx,sy}=r
    const families=[],gaps=[],aligned=[]
    const large=boxes.slice().sort((a,b)=>b.w*b.h-a.w*a.h)
    for(const b of large){
      const family=families.find(({first:a})=>near(a.w,b.w,Math.max(2,a.w*.05))&&near(a.h,b.h,Math.max(2,a.h*.06)))
      if(family)family.items.push(b)
      else families.push({first:b,items:[b]})
    }
    function bands(nodes,key,epsilon){
      const groups=[]
      for(const b of nodes.slice().sort((a,b)=>a[key]-b[key])){
        if(!groups.length||b[key]-groups.at(-1)[0][key]>epsilon)groups.push([])
        groups.at(-1).push(b)
      }
      return groups
    }
    const grids=[]
    for(const {first,items} of families){
      if(items.length<2)continue
      const rows=bands(items,'y',Math.max(2,first.h*.05)),cols=bands(items,'x',Math.max(2,first.w*.04))
      const dx=[],dy=[]
      function spaces(groups,key,dimension,mult,out){
        for(const group of groups){
          group.sort((a,b)=>a[key]-b[key])
          for(let i=1;i<group.length;i++){
            const a=group[i-1],gap=group[i][key]-a[key]-a[dimension]
            if(gap>0&&gap<=Math.max(24,a[dimension]*.9)){gaps.push(gap*mult);out.push(gap*mult)}
          }
        }
      }
      spaces(rows,'x','w',sx,dx);spaces(cols,'y','h',sy,dy)
      if(items.length<3)continue
      const occupancy=items.length/(rows.length*cols.length)
      const regular=list=>{const m=median(list);return !list.length||list.filter(v=>near(v,m,Math.max(2,m*.15))).length/list.length>=.7}
      if(occupancy<.7||!regular(dx)||!regular(dy)||(cols.length>1&&!dx.length)||(rows.length>1&&!dy.length))continue
      const grid={columns:cols.length,rows:rows.length,count:items.length,cellWidth:Math.round(first.w*sx),cellHeight:Math.round(first.h*sy),
        gapX:Math.round(median(dx))||null,gapY:Math.round(median(dy))||null,
        confidence:occupancy>=.94&&items.length>=4?'high':'medium'}
      grids.push(grid)
    }
    for(const [k,scale] of [['x',sx],['y',sy]]){
      const groups=bands(large,k,2).filter(g=>g.length>=3).sort((a,b)=>b.length-a.length)
      if(groups.length)aligned.push({axis:k,px:Math.round(groups[0][0][k]*scale),count:groups[0].length})
    }
    grids.sort((a,b)=>b.count-a.count)
    const splitCandidates=[]
    for(const b of large){
      const x=b.x/w,right=(b.x+b.w)/w
      if(b.h/h>=.52&&b.w/w>=.14&&b.w/w<=.81&&(x<.08||right>.92)){
        const left=x<.08,cut=left?right:x
        const other=large.filter(a=>left?a.x>=b.x+b.w-1:a.x+a.w<=b.x+1)
        const opposite=other.find(a=>a.h>=.5*h&&a.w>.13*w&&Math.abs((left?a.x:a.x+a.w)/w-cut)<.065)
        const pct=opposite?100*(cut+(left?opposite.x:opposite.x+opposite.w)/w)/2:100*cut
        splitCandidates.push({leftPct:round(pct),rightPct:round(100-pct),confidence:opposite?'high':other.length>1?'medium':'low'})
      }
    }
    // A multi-column row of tall panels should never imply a two-column split.
    const tall=large.filter(b=>b.h/h>=.52&&b.w/w>=.12)
    const split=tall.length>2?null:splitCandidates.find(x=>x.confidence==='high')||splitCandidates[0]||null
    const bandsFound=large.filter(b=>b.w>=w*.65&&b.h<h*.26&&(b.y<h*.08||b.y+b.h>h*.92))
      .map(b=>({position:b.y<h*.08?'top':'bottom',height:Math.round(b.h*sy)})).slice(0,4)
    const regions=large.slice(0,64).map(b=>({x:Math.round(b.x*sx),y:Math.round(b.y*sy),
      width:Math.round((b.x+b.w)*sx)-Math.round(b.x*sx),height:Math.round((b.y+b.h)*sy)-Math.round(b.y*sy),
      color:b.color,fill:b.fill}))
    return {regions,bands:bandsFound,split,grids:grids.slice(0,4),aligned,gaps:summarize(gaps,Math.max(sx,sy)).filter(g=>g.count>=2)}
  }
  // Join short interruptions in a projection, keeping the end exclusive.
  function spans(start,end,test,bridge=0){
    const out=[]
    for(let i=start;i<end;i++){
      if(!test(i))continue
      const last=out.at(-1)
      if(last&&i-last.end<=bridge)last.end=i+1
      else out.push({start:i,end:i+1})
    }
    return out
  }

  // A muted background can connect white cards to a frame or to one another.
  // Check the tighter fill boundaries against independent row and column projections.
  function subtlePanels(r,theme){
    const {w,h,n,data,sx,sy}=r
    if(Math.min(w,h)<160||!['light','dark'].includes(theme))return
    const tone=new Uint8Array(n),histogram=new Uint32Array(256)
    for(let p=0;p<n;p++){
      const i=p*4
      if(data[i+3]<128)continue
      const luma=(data[i]*54+data[i+1]*183+data[i+2]*19+128)>>8
      tone[p]=theme==='light'?luma:255-luma
      histogram[tone[p]]++
    }
    const modes=Array.from(histogram.keys()).filter(i=>i>128&&histogram[i]>n*.035).sort((a,b)=>histogram[b]-histogram[a])
    const surface=modes[0],back=modes.find(i=>surface-i>=8&&surface-i<=44)
    if(back===undefined)return
    const fine=components(r,4,.12)
    if(fine.truncated)return
    const cutoff=(back+surface)/2
    const frame=fine.boxes.find(b=>{
      if(b.w<w*.72||b.h<h*.72||b.fill>=.85)return false
      const shade=median(rgb(b.color))
      return near(theme==='light'?shade:255-shade,back,5)
    })
    const {x:west,y:north,w:width,h:height}=frame||{x:0,y:0,w,h}
    const east=west+width,south=north+height
    const rows=new Uint16Array(h)
    for(let y=north;y<south;y++)
      for(let x=west;x<east;x++)if(tone[y*w+x]>=cutoff)rows[y]++
    const bands=spans(north,south,y=>rows[y]>=width*.28,Math.max(2,Math.round(height*.005)))
      .filter(b=>b.end-b.start>=height*.10)
    if(!bands.length||bands.length>8)return
    const panels=[]
    for(const {start,end} of bands){
      const columns=new Uint16Array(w)
      for(let y=start;y<end;y++)
        for(let x=west;x<east;x++)if(tone[y*w+x]>=cutoff)columns[x]++
      const blocks=spans(west,east,x=>columns[x]>=(end-start)*.25,Math.max(1,Math.round(width*.002)))
        .filter(b=>b.end-b.start>=width*.1)
      if(!blocks.length||blocks.length>6)return
      panels.push(blocks.map(b=>({x:b.start,y:start,w:b.end-b.start,h:end-start})))
    }
    const first=panels[0][0],left=first.x,right=panels[0].at(-1).x+panels[0].at(-1).w
    if(right-left<width*.50||panels.some(row=>!near(row[0].x,left,width*.03)||
      !near(row.at(-1).x+row.at(-1).w,right,width*.03)))return
    const cards=fine.boxes.filter(b=>b.fill>=.6&&b.w>=width*.085&&b.w<width*.5&&b.h>=height*.07&&
      b.x>=left-2&&b.x+b.w<=right+2&&b.y>=first.y-2&&b.y+b.h<=first.y+first.h+2)
    const grid=layout(cards,r).grids.find(g=>g.columns>=3&&g.rows===1&&g.count===cards.length)
    if(!grid&&!(panels.length>=2&&panels.some(row=>row.length>1)))return
    const notes=[],px=x=>Math.round(x*sx),py=y=>Math.round(y*sy)
    const sizes=b=>px(b.w)+' × '+py(b.h)+' px'
    const address=b=>' at ('+px(b.x)+', '+py(b.y)+')'
    // A text row needs ink in more than one position. A dense illustration
    // interrupts the background across a substantial height of the panel.
    function detail(b){
      const dense=new Uint16Array(b.h),ink=new Uint16Array(b.h),coverage=new Uint16Array(b.w)
      for(let j=0;j<b.h;j++){
        for(let i=0;i<b.w;i++){
          const value=tone[(j+b.y)*w+i+b.x]
          if(value<surface-14)dense[j]++
          if(value<surface-90){ink[j]++;coverage[i]++}
        }
      }
      const graphic=spans(0,b.h,j=>dense[j]>b.w*.35,3).find(s=>s.end-s.start>b.h*.25)
      if(graphic)return 'A dense graphic occupies roughly '+Math.round(100*(graphic.end-graphic.start)/b.h)+'% of its height, starting '+py(graphic.start)+' px below the top. Its content is unknown.'
      const lines=spans(0,b.h,j=>ink[j]>=Math.max(3,b.w*.006),2)
      const groups=spans(0,b.w,i=>coverage[i]>1,Math.max(3,Math.round(b.w*.015)))
      const pitch=summarize(lines.slice(1).map((s,i)=>s.start-lines[i].start),Math.max(2,height*.006),1)[0]
      if(pitch?.count>=2&&pitch.px>b.h*.055&&groups.length>=3)
        return 'Table-like rows repeat about every '+py(pitch.px)+' px across several aligned columns.'
      return ''
    }
    const rail=left-west
    if(rail>=width*.1&&rail<=width*.35){
      const marks=spans(north,south,y=>{
        let count=0
        for(let x=west;x<left;x++)if(tone[y*w+x]<surface-90)count++
        return count>=3
      },2)
      if(marks.length>=3)notes.push('Possible left navigation rail, '+px(rail)+' px wide ('+round(100*rail/width)+'% of the inner frame).')
    }
    if(first.y-north>height*.05)notes.push('Allow about '+py(first.y-north)+' px above the main panels for the top bar.')
    panels.forEach((row,i)=>{
      const area=row.map(b=>sizes(b)+address(b)).join(', ')
      notes.push('Panel row '+(i+1)+' from left to right — '+area+'.')
      if(!i&&grid){
        const accents=[]
        let charts=0
        for(const card of cards.sort((a,b)=>a.x-b.x)){
          const samples=[],stroke=new Uint16Array(card.w)
          const inset=Math.ceil(card.h*.05)
          for(let y=card.y+inset;y<card.y+card.h-inset;y++)for(let x=card.x;x<card.x+card.w;x++){
            const k=(y*w+x)*4,a=data[k],b=data[k+1],c=data[k+2]
            if(data[k+3]<128||Math.max(a,b,c)-Math.min(a,b,c)<=44)continue
            if(x-card.x>card.w/2){
              stroke[x-card.x]++
              samples.push([a,b,c])
            }
          }
          const thin=spans(0,card.w,x=>stroke[x]>0&&stroke[x]<card.h*.12,Math.ceil(card.w*.03))
          if(thin.some(s=>s.end-s.start>card.w*.18))charts++
          if(samples.length>card.w*card.h*.002)accents.push(hex([0,1,2].map(channel=>median(samples.map(s=>s[channel])))))
        }
        notes.push('The first row contains '+grid.columns+' equal cards.'+
          (charts>grid.columns/2?' Thin colored strokes on their right sides suggest small trend charts.':'')+
          (accents.length===grid.columns?' Approximate accents from left to right — '+accents.join(', ')+'.':''))
      }else row.forEach((b,j)=>{
        const text=detail(b)
        if(text)notes.push('Panel '+(j+1)+' in row '+(i+1)+'. '+text)
      })
    })
    return {structure:notes,grid}
  }

  function analyze(frame){
    const r=raster(frame),p=palette(r),c=components(r)
    const useful=c.flat>.25&&p.opaquePct>=15&&r.w>=32&&r.h>=32&&!c.truncated
    const result=layout(useful?c.boxes:[],r),type=typography(useful?c.marks:[],r)
    const subtle=useful&&!result.split&&(!result.grids.length||result.grids[0].rows===1)?subtlePanels(r,p.theme):undefined
    if(subtle?.grid&&!result.grids.length)result.grids.push(subtle.grid)
    const confidence=!useful?'low':subtle?'medium':result.grids.length||result.split?.confidence==='high'?'high':result.regions.length>=2?'medium':'low'
    const notes=[]
    if(!useful)notes.push('Too little stable geometry for a layout estimate.')
    if(c.truncated)notes.push('Too many components. Select a smaller area.')
    if(!type.lines)notes.push('No reliable text line estimates.')
    if(r.sx>1)notes.push('Measurements scaled from a reduced image.')
    return {schema:version,width:r.W,height:r.H,confidence,...p,...result,type,notes,...subtle?{structure:subtle.structure}:{}}
  }


  function brief(a,intent='Use the layout as inspiration'){
    const list=[intent.trim().replace(/[.。]+$/,'')+'.',
      'Reference crop '+a.width+' × '+a.height+' px. Appearance looks '+a.theme+'. Layout confidence '+a.confidence+'.']
    const s=a.split
    if(a.structure)list.push('Estimated layout in screenshot pixels (origin at top left)\n'+a.structure.map(line=>'• '+line).join('\n'))
    if(s)list.push('Possible two-column layout, about '+s.leftPct+'% left and '+s.rightPct+'% right ('+s.confidence+' confidence).')
    for(const b of a.bands)list.push('Wide band near the '+b.position+', about '+b.height+' px high.')
    for(const g of a.grids.slice(0,2)){
      list.push(g.count+' similar blocks across '+g.columns+' column(s) and '+g.rows+' row(s), about '+g.cellWidth+' × '+g.cellHeight+' px each'+
        (g.gapX?', horizontal gap '+g.gapX+' px':'')+(g.gapY?', vertical gap '+g.gapY+' px':'')+' ('+g.confidence+' confidence).')
    }
    if(a.regions.length&&!a.split&&!a.grids.length&&!a.structure)list.push('Largest flat regions in screenshot pixels — '+a.regions.slice(0,3).map(b=>b.width+' × '+b.height+' at ('+b.x+', '+b.y+')').join(', ')+'.')
    if(a.gaps.length)list.push('Recurring gaps near '+a.gaps.slice(0,3).map(g=>g.px+' px').join(', ')+'.')
    for(const k of a.aligned)list.push(k.count+' regions align at '+k.axis+' ≈ '+k.px+' px.')
    if(a.colors.length)list.push('Palette by visible coverage — '+a.colors.map(p=>p.hex+' ('+p.pct+'%)').join(', ')+'.')
    if(a.type.lines){
      list.push('Possible text ink heights near '+a.type.heights.map(k=>k.px+' px').join(', ')+' ('+a.type.confidence+' confidence). CSS font sizes and font families need confirmation.')
      if(a.type.pitch.length)list.push('Estimated baseline spacing near '+a.type.pitch[0].px+' px.')
      const base=a.type.heights[0],big=Math.max(...a.type.heights.map(m=>m.px))
      if(base.count>1&&big>base.px*1.3)list.push('The larger text appears about '+round(big/base.px)+'× the common ink height.')
    }
    if(a.confidence==='low'){
      if(a.edges?.x?.length)list.push('Possible vertical edges from left '+a.edges.x.join(', ')+'.')
      if(a.edges?.y?.length)list.push('Possible horizontal edges from top '+a.edges.y.join(', ')+'.')
    }
    list.push(...(a.notes||[]),'Adapt the visual patterns to the current application. Preserve existing language, business rules, accessibility and permissions. Verify behavior separately.')
    return list.join('\n\n')
  }
  // Backwards-compatible three-key result. Rich measurements live off the enumerable surface.
  function measure(frame){
    const a=analyze(frame),out={colors:a.colors.map(c=>c.hex),x:a.edges.x,y:a.edges.y}
    Object.defineProperty(out,'analysis',{value:a})
    return out
  }
  function describe(stats,w,h,intent){
    const a=stats.analysis||(stats.schema===version?stats:null)
    if(!a)return [intent||'Use as a visual reference.', 'Palette '+stats.colors.join(', '),'Vertical edges '+stats.x.join(', '),'Horizontal edges '+stats.y.join(', ')].join('\n')
    return brief(a,intent)+(a.width!==w||a.height!==h?'\n\nThe selected area is '+w+' × '+h+' px. All measurements above describe the resized analysis image.':'')
  }
  // Portable profiles contain only bounded measurements. Ignore any unrecognized input fields.
  function profile(a){
    function bad(){throw Error('Invalid visual profile. Use a profile exported by this version.')}
    function num(v,max,min=0){if(!Number.isFinite(v)||v<min||v>max)bad();return v}
    function size(v,max=8192){if(!Number.isInteger(v))bad();return num(v,max,1)}
    function one(x,values){if(!values.includes(x))bad();return x}
    function list(v,max,fn){if(!Array.isArray(v)||v.length>max)bad();return v.map(fn)}
    function color(v){if(typeof v!=='string'||!/^#[0-9a-f]{6}$/i.test(v))bad();return v.toLowerCase()}
    function score(v){return one(v,['high','medium','low','unknown'])}
    function hist(v){return list(v,5,k=>({px:size(k.px),count:size(k.count,16000)}))}
    if(a?.schema!==version)bad()
    const width=size(a.width),height=size(a.height)
    const fields={schema:version,width,height,theme:one(a.theme,['light','dark','mixed','unknown']),confidence:score(a.confidence),
      colors:list(a.colors,8,p=>({hex:color(p.hex),pct:num(p.pct,100)})),
      split:a.split?{leftPct:num(a.split.leftPct,100),rightPct:round(100-a.split.leftPct),confidence:score(a.split.confidence)}:null,
      grids:list(a.grids,4,g=>({columns:size(g.columns,500),rows:size(g.rows,500),count:size(g.count,500),
        gapX:g.gapX===null?null:size(g.gapX),gapY:g.gapY===null?null:size(g.gapY),cellWidth:size(g.cellWidth),cellHeight:size(g.cellHeight),confidence:score(g.confidence)})),
      regions:list(a.regions,64,b=>{
        const v={x:num(b.x,width),y:num(b.y,height),width:size(b.width,width),height:size(b.height,height),color:color(b.color),fill:num(b.fill,1)}
        if(v.x+v.width>width||v.y+v.height>height)bad()
        return v
      }),
      gaps:hist(a.gaps),aligned:list(a.aligned,2,b=>({axis:one(b.axis,['x','y']),px:num(b.px,8192),count:size(b.count,500)})),
      bands:list(a.bands,4,b=>({position:one(b.position,['top','bottom']),height:size(b.height)})),
      type:{lines:num(a.type.lines,8000),heights:hist(a.type.heights),pitch:hist(a.type.pitch),confidence:score(a.type.confidence)}}
    return fields
  }
  function readProfile(text){
    if(typeof text!=='string'||text.length>64000)throw Error('Use a profile under 64,000 characters.')
    try{return profile(JSON.parse(text))}catch{throw Error('Invalid visual profile. Choose an exported JSON profile.')}
  }
  function tokens(a){
    const p=profile(a),css=['/* Candidate values from screenshot pixels. Check scale before use. */',':root {']
    const put=(name,v)=>css.push('  --reference-'+name+': '+v+';')
    p.colors.forEach((c,i)=>put('color-'+(i+1),c.hex))
    p.gaps.slice().sort((a,b)=>a.px-b.px).forEach((g,i)=>put('gap-'+(i+1),g.px+'px'))
    if(p.split)put('left-column',p.split.leftPct+'%')
    const g=p.grids[0]
    if(g){
      put('cell-width',g.cellWidth+'px');put('cell-height',g.cellHeight+'px')
      if(g.gapX)put('column-gap',g.gapX+'px')
      if(g.gapY)put('row-gap',g.gapY+'px')
    }
    return css.concat('}').join('\n')
  }
  function compare(reference,candidate){
    const a=profile(reference),b=profile(candidate),checks=[]
    const row=(label,ref,actual,result)=>checks.push({label,reference:String(ref??'—'),actual:String(actual??'—'),status:result===null?'unknown':result?'match':'changed'})
    const same=a.width===b.width&&a.height===b.height
    row('Dimensions',a.width+' × '+a.height,b.width+' × '+b.height,same)
    row('Appearance',a.theme,b.theme,[a.theme,b.theme].some(t=>t==='unknown')?null:a.theme===b.theme)
    const pair=(label,x,y,delta,unit='',requiresSize=false)=>row(label,x==null?null:x+unit,y==null?null:y+unit,
      x==null||y==null||(requiresSize&&!same)?null:near(x,y,delta))
    if(a.split||b.split)pair('Left column',a.split?.leftPct,b.split?.leftPct,2,'%')
    const g=a.grids[0],h=b.grids[0]
    if(g||h){
      pair('Grid columns',g?.columns,h?.columns,0)
      pair('Grid rows',g?.rows,h?.rows,0)
      for(const [k,label] of [['gapX','Column gap'],['gapY','Row gap'],['cellWidth','Cell width'],['cellHeight','Cell height']])
        if(g?.[k]||h?.[k])pair(label,g?.[k],h?.[k],2,' px',true)
    }
    if(a.type.heights.length||b.type.heights.length)pair('Common ink height',a.type.heights[0]?.px,b.type.heights[0]?.px,2,' px',true)
    const palette=p=>p.colors.filter(c=>c.pct>=2)
    const old=palette(a),now=palette(b)
    const missing=(colors,match)=>colors.filter(c=>!match.some(m=>dist(rgb(c.hex),rgb(m.hex))<=18))
    const lost=missing(old,now),added=missing(now,old)
    row('Main colors',old.map(t=>t.hex).join(' ')||null,now.map(t=>t.hex).join(' ')||null,
      old.length&&now.length?!lost.length&&!added.length:null)
    if(a.regions.length||b.regions.length){
      const pool=b.regions.slice()
      let hits=0
      for(const k of a.regions){
        const j=pool.findIndex(c=>['x','y','width','height'].every(t=>near(k[t],c[t],3)))
        if(j!==-1){hits++;pool.splice(j,1)}
      }
      row('Region positions',a.regions.length+' regions',same?hits+' matched, '+pool.length+' new':null,
        same&&a.regions.length&&b.regions.length?hits===a.regions.length&&!pool.length:null)
    }
    const verdict=checks.some(c=>c.status==='changed')?'changed':
      checks.some(c=>c.status==='unknown')||[a,b].some(p=>p.confidence==='low'||p.confidence==='unknown')?'inconclusive':'within tolerances'
    return {verdict,checks}
  }
  function diff(a,b,tolerance=12){
    check(a);check(b)
    if(!Number.isInteger(tolerance)||tolerance<0||tolerance>255)throw Error('Use an integer pixel tolerance from 0 to 255.')
    if(a.width!==b.width||a.height!==b.height)return {comparable:false,reason:'Use matching image dimensions for a pixel comparison.'}
    let pixels=0,l=a.width,t=a.height,r=-1,bot=-1
    const A=a.data,B=b.data
    for(let i=0;i<A.length;i+=4){
      const aa=A[i+3],ab=B[i+3]
      if(Math.abs(aa-ab)<=tolerance&&Math.abs(A[i]*aa-B[i]*ab)<=255*tolerance&&
         Math.abs(A[i+1]*aa-B[i+1]*ab)<=255*tolerance&&Math.abs(A[i+2]*aa-B[i+2]*ab)<=255*tolerance)continue
      pixels++
      const x=(i/4)%a.width,y=Math.floor(i/4/a.width)
      if(l>x)l=x
      if(t>y)t=y
      if(r<x)r=x
      bot=y
    }
    return {comparable:true,tolerance,pixels,pct:Math.round(pixels*1000000/(a.width*a.height))/10000,
      bounds:pixels?{x:l,y:t,width:r-l+1,height:bot-t+1}:null}
  }

  function cropRect(a,b,w,h){
    const clip=(k,m,x)=>Math.min(m,Math.max(k,Math.round(x)))
    const l=clip(0,w,Math.min(a.x,b.x)),t=clip(0,h,Math.min(a.y,b.y))
    const width=clip(0,w,Math.max(a.x,b.x))-l,height=clip(0,h,Math.max(a.y,b.y))-t
    if(width<4||height<4)return null
    return [l,t,width,height]
  }
  function dimensions(bytes,ext){
    const d=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
    const code=(start,n)=>String.fromCharCode(...bytes.subarray(start,start+n))
    const u=i=>d.getUint16(i,true)
    let w=0,h=0
    if(bytes.length<24)throw Error('This image is incomplete.')
    if(ext==='png'&&d.getUint32(0)===0x89504e47&&d.getUint32(4)===0x0d0a1a0a&&code(12,4)==='IHDR'){
      w=d.getUint32(16);h=d.getUint32(20)
    }else if(ext==='gif'&&/^GIF8[79]a$/.test(code(0,6))){
      w=u(6);h=u(8)
    }else if(ext==='webp'&&code(0,4)==='RIFF'&&code(8,4)==='WEBP'&&bytes.length>=30){
      const chunk=code(12,4)
      if(chunk==='VP8X'){w=1+u(24)+bytes[26]*65536;h=1+u(27)+bytes[29]*65536}
      if(chunk==='VP8 '){w=u(26)&16383;h=u(28)&16383}
      if(chunk==='VP8L'){const bits=d.getUint32(21,true);w=1+(bits&16383);h=1+((bits>>>14)&16383)}
    }else if(['jpeg','jpg'].includes(ext)&&d.getUint16(0)===0xffd8){
      for(let p=2;p+9<bytes.length&&bytes[p]===255;){
        const marker=bytes[p+1],length=d.getUint16(p+2)
        if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){w=d.getUint16(p+7);h=d.getUint16(p+5);break}
        if(length<2)break
        p+=2+length
      }
    }
    if(!w||!h||w>8192||h>8192||w*h>16000000)throw Error('Use a valid image up to 16 megapixels and 8,192 pixels on either side.')
    return [w,h]
  }
  // Call this from the existing attachment review after a crop is committed.
  function review(source,intent){
    if(!source)throw Error('Select an image first.')
    const frame=typeof source.getContext==='function'?source.getContext('2d').getImageData(0,0,source.width,source.height):source
    const result=analyze(frame)
    return {analysis:result,text:brief(result,intent),profile:profile(result),css:tokens(result)}
  }
  return Object.freeze({version,review,measure,describe,dimensions,cropRect,analyze,brief,profile,readProfile,tokens,compare,diff})
}
export {visualTools}
export default visualTools()
