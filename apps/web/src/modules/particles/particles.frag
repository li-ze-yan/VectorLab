#version 300 es
precision highp float;
in vec2 vCoord;
in vec4 vColor;
in vec3 vStyle;
out vec4 rendered;
void main(){
  vec2 d=abs(vCoord);
  float r=length(d);
  float border=mix(r,max(d.x+.11*d.y,d.y+.06*d.x),vStyle.y);
  float aa=clamp(.58*fwidth(border),.052,.98);
  float cover=1.-smoothstep(1.-aa,1.+aa,border);
  if(vStyle.x>.002){
    float crossSection=max(d.x,d.y)+min(d.x,d.y)*6.8;
    cover=max(cover,vStyle.x*(1.-smoothstep(.55,3.46,crossSection)));
  }
  float alpha=vColor.a*cover;
  rendered=vec4(vColor.rgb*alpha,alpha);
}
