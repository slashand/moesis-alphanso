// Adapted from the Alphanso Visual 1.0 inspector for the shared Moesis attachment dialog.
// Comparison data and copied measurements never become message parts.
window.moesisVisualInspector = function attachInspector(parent, visual, selected, identify) {
  'use strict'
  const doc=parent.ownerDocument
  const add=(to,tag,text,css)=>{
    const n=doc.createElement(tag);n.className=css||''
    if(text)n.textContent=text
    to.append(n);return n
  }
  const panel=add(parent,'details')
  add(panel,'summary','Design details')
  panel.className='composer-design'
  const row=add(panel,'div','','composer-review-row')
  const caption=add(panel,'p','','composer-review-note'),out=add(panel,'textarea','','composer-review-text')
  caption.setAttribute('role','status')
  out.readOnly=true;out.hidden=true;out.setAttribute('aria-label','Local design measurements')
  const tools=add(panel,'div','','composer-review-row')
  let stamp=0
  const action=(at,label,fn)=>{
    const b=add(at,'button',label,'composer-review-button');b.type='button'
    b.onclick=async()=>{
      try{await fn()}catch(e){show('Local analysis could not finish.',e.message)}
    }
    return b
  }
  function show(title,text){
    caption.textContent=title;out.value=text;out.hidden=tools.hidden=false
  }
  function reset(){
    stamp++;out.value='';caption.textContent='';out.hidden=tools.hidden=true
  }
  function source(){
    const c=selected()
    if(!c)throw Error('Select a crop first.')
    return c.getContext('2d').getImageData(0,0,c.width,c.height)
  }
  function format(report,d){
    const pixel=d?.comparable?d.pixels+(d.pixels===1?' changed pixel (':' changed pixels (')+d.pct+'%) at tolerance 12.':d?.reason||'Profile comparison only.'
    const bounds=d?.bounds
    const location=bounds?['Changed area '+bounds.width+' × '+bounds.height+' px at ('+bounds.x+', '+bounds.y+').']:[]
    return [pixel,...location,...report.checks.map(c=>c.label+'  ·  '+c.reference+' → '+c.actual+'  ['+c.status+']'),
      'Confirm functionality separately.'].join('\n')
  }
  action(row,'CSS tokens',()=>{reset();show('Review the scale before applying CSS.', visual.tokens(visual.analyze(source())))})
  action(row,'Profile',()=>{reset();show('Copy and save this JSON as a visual profile. It contains measurements only.',JSON.stringify(visual.profile(visual.analyze(source())),null,2))})
  action(row,'Compare',()=>{
    reset()
    const id=stamp,crop=selected()
    const input=doc.createElement('input');input.type='file';input.accept='.json,.png,.jpg,.jpeg,.gif,.webp'
    input.onchange=async()=>{
      const valid=()=>id===stamp&&panel.open&&panel.isConnected&&selected()===crop
      try{
        const file=input.files[0];if(!file||!valid())return
        const ext=identify(file.name,file.size)
        if(!['json','png','jpg','jpeg','gif','webp'].includes(ext))throw Error('Choose a screenshot or an exported JSON profile.')
        if(file.size>(ext==='json'?64000:12*1024*1024))throw Error('Use a profile under 64 KB or a screenshot up to 12 MiB.')
        let report,d
        if(ext==='json'){
          const p=visual.readProfile(await file.text())
          if(!valid())return
          report=visual.compare(p,visual.analyze(source()))
        }else{
          const bytes=new Uint8Array(await file.arrayBuffer())
          if(bytes.length!==file.size)throw Error('The file changed. Select it again.')
          visual.dimensions(bytes,ext)
          if(!valid())return
          const bitmap=await createImageBitmap(file)
          try{
            if(!valid())return
            if(bitmap.width*bitmap.height>16000000||Math.max(bitmap.width,bitmap.height)>8192)throw Error('Resize the screenshot first.')
            const canvas=doc.createElement('canvas')
            canvas.width=bitmap.width;canvas.height=bitmap.height
            const ctx=canvas.getContext('2d');ctx.drawImage(bitmap,0,0)
            const ref=source(),actual=ctx.getImageData(0,0,canvas.width,canvas.height)
            report=visual.compare(visual.analyze(ref),visual.analyze(actual));d=visual.diff(ref,actual)
          }finally{bitmap.close()}
        }
        if(valid())show((ext==='json'?'Profile → current crop':'Current crop → second image')+' · '+report.verdict,format(report,d))
      }catch(e){if(valid()){reset();caption.textContent='Could not compare these references. '+(e instanceof Error?e.message:'Choose a different file.')}}
    }
    input.click()
  })
  action(tools,'Copy',async()=>{
    const id=stamp
    try{await navigator.clipboard.writeText(out.value);if(id===stamp)caption.textContent='Copied.'}
    catch{if(id!==stamp)return;out.focus();out.select();caption.textContent='Press Ctrl+C or Cmd+C to copy.'}
  })
  reset()
  panel.ontoggle=()=>{if(!panel.open)reset()}
  return {reset,dispose(){reset();panel.remove()}}
};
