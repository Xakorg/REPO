/*
 * hello_bfos.js -- minimal hardware sanity app for the Mi Band 8.
 *
 * Four LVGL objects only (background, title, hint, back arrow). If this bin
 * launches and exits cleanly on the band, the container/flash path is sound
 * and any remaining reboot comes from the full BDFOS app; if this reboots
 * too, the problem is the container or the upload, not the launcher code.
 *
 * The seven data markers stay in one declaration line so the Android slot
 * patcher sees the exact same contract as the full bundle.
 */
var F=4163,E=[7],G=0x10B981;
var GA=/*BANDFORGE_GMAIL_JSON*/[],GC=/*BANDFORGE_CHAT_JSON*/[],GT=/*BANDFORGE_TASKS_JSON*/[],GN=/*BANDFORGE_NOTES_JSON*/[],GK=/*BANDFORGE_CAL_JSON*/[],GM=/*BANDFORGE_MUSIC_JSON*/[],GD=/*BANDFORGE_DRAFT_JSON*/[];

function L(x,y,w,h,text,color){
  var o=create_label(0,x,y,w,h);
  set_label_font(o,F);
  set_label_content_align(o,3);
  set_label_text(o,text);
  set_label_color(o,color);
  return o;
}
function INIT(){
  create_img(0,"bg.bin",0,0);
  L(12,150,168,40,"HELLO BFOS",0xFFFFFF);
  L(12,198,168,26,"TAP ARROW TO EXIT",G);
  var b=create_img(0,"return.bin",4,420);
  addEvent(b,E,function(){exit_game()});
}
try{INIT()}catch(e){}
