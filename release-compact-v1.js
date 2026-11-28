(function(root){'use strict';const v=root.ShitouReleaseV50;if(!v)return;
function compact(){document.title='孫悟空STOCK 9.2LX';document.documentElement.dataset.releaseVersion=v.code;document.querySelectorAll('.version-pill,footer strong,.tower-version').forEach(e=>{const value=e.classList.contains('version-pill')?'9.2LX':'孫悟空STOCK 9.2LX';if(e.textContent!==value)e.textContent=value;});}
compact();document.getElementById('releaseDetails')?.remove();
document.querySelectorAll('.version-pill,footer strong').forEach(e=>new MutationObserver(compact).observe(e,{childList:true,characterData:true,subtree:true}));document.addEventListener('DOMContentLoaded',compact,{once:true});root.ShitouCompactRelease=Object.freeze({compact,displayCode:'9.2LX',fullCode:v.code});
})(globalThis);
