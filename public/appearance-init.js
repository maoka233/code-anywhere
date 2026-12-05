// Apply the allowlisted local preference before first paint. No inline script,
// provider configuration, network call or conversation state is involved.
(function(){
  var choice='jade';
  try{choice=localStorage.getItem('pa.appearance')||'jade';}catch(e){}
  var ids=['jade','ocean','violet','sand','graphite','system'];
  if(ids.indexOf(choice)<0)choice='jade';
  var theme=choice==='system'?(matchMedia('(prefers-color-scheme: dark)').matches?'graphite':'jade'):choice;
  var colors={jade:'#f9f9f9',ocean:'#edf2f8',violet:'#f2eff7',sand:'#f2ece3',graphite:'#111720'};
  if(typeof navigator!=='undefined'&&navigator){
    var ua=(navigator.platform||'')+' '+(navigator.userAgent||'');
    document.documentElement.dataset.os=/Win/i.test(ua)?'windows':/Mac|iPhone|iPad|iPod/i.test(ua)?'apple':'other';
  }
  document.documentElement.dataset.theme=theme;
  document.documentElement.dataset.appearance=choice;
  document.documentElement.style.colorScheme=theme==='graphite'?'dark':'light';
  document.documentElement.style.backgroundColor=colors[theme];
  var meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.setAttribute('content',colors[theme]);
})();
