"""Candidata: aponta o Ç maiúsculo da Assistant para uma cedilha com desenho (o uni0327.cap vem vazio)."""
import sys,glob,os
from fontTools.ttLib import TTFont
from fontTools.pens.boundsPen import BoundsPen
src,dst=sys.argv[1],sys.argv[2]
def b(t,n):
    gs=t.getGlyphSet(); p=BoundsPen(gs); gs[n].draw(p); return p.bounds
for f in sorted(glob.glob(src+"/assistant-*.woff2")):
    t=TTFont(f); cm=t.getBestCmap(); g=t['glyf']
    cedilha=cm[0x00B8]; C=cm[ord('C')]; c=cm[ord('c')]
    comp=g[cm[0xC7]].components[1]
    bc,bC,bm=b(t,c),b(t,C),b(t,cm[0xE7])
    assert b(t,cedilha), "cedilha sem desenho"
    comp.glyphName=cedilha
    # mesma posição relativa ao centro que o ç minúsculo (que está certo)
    ced=b(t,cedilha)
    low_center=(bc[0]+bc[2])/2
    comp.x=round((bC[0]+bC[2])/2 - (ced[0]+ced[2])/2)
    comp.y=round((bm[1]) - ced[1])
    g[cm[0xC7]].recalcBounds(g)
    out=os.path.join(dst,os.path.basename(f)); t.flavor='woff2'; t.save(out)
    r=TTFont(out); print(os.path.basename(f), 'C', b(r,C), 'Ç', b(r,cm[0xC7]), 'ç', b(r,cm[0xE7]))
