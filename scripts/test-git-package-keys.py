# Only use with the disposable Xvfb display created by the runtime fixture.
import ctypes as c
import json
import re
import sys
from pathlib import Path

# Refuse the ambient desktop: read only the display recorded by the JS fixture.
root = Path(sys.argv.pop(1)).resolve()
workspace = Path(__file__).resolve().parent.parent
assert root.parent == workspace / '.yarn' and root.name.startswith('r-')
assert (root / 'test-owned').read_text() == 'git-package-smoke'
display = (root / 'display').read_text().strip()
assert re.fullmatch(r':\d+(?:\.\d+)?', display), 'Expected a private local Xvfb display'

x = c.CDLL('libX11.so.6'); t = c.CDLL('libXtst.so.6')
x.XOpenDisplay.argtypes=[c.c_char_p]; x.XOpenDisplay.restype=c.c_void_p
x.XDefaultRootWindow.argtypes=[c.c_void_p]; x.XDefaultRootWindow.restype=c.c_ulong
x.XQueryTree.argtypes=[c.c_void_p,c.c_ulong,c.POINTER(c.c_ulong),c.POINTER(c.c_ulong),c.POINTER(c.POINTER(c.c_ulong)),c.POINTER(c.c_uint)]
x.XFetchName.argtypes=[c.c_void_p,c.c_ulong,c.POINTER(c.c_char_p)]
x.XFree.argtypes=[c.c_void_p]; x.XSetInputFocus.argtypes=[c.c_void_p,c.c_ulong,c.c_int,c.c_ulong]; x.XFlush.argtypes=[c.c_void_p]
x.XStringToKeysym.argtypes=[c.c_char_p]; x.XStringToKeysym.restype=c.c_ulong
x.XKeysymToKeycode.argtypes=[c.c_void_p,c.c_ulong]; x.XKeysymToKeycode.restype=c.c_uint
x.XCloseDisplay.argtypes=[c.c_void_p]
t.XTestFakeKeyEvent.argtypes=[c.c_void_p,c.c_uint,c.c_int,c.c_ulong]
d=x.XOpenDisplay(display.encode()); assert d
windows=[]
def scan(w, depth=0):
    name=c.c_char_p()
    if x.XFetchName(d,w,c.byref(name)) and name.value:
        windows.append((w,name.value.decode(errors='replace'))); x.XFree(name)
    if depth>=3: return
    root=c.c_ulong();parent=c.c_ulong();children=c.POINTER(c.c_ulong)();count=c.c_uint()
    if x.XQueryTree(d,w,c.byref(root),c.byref(parent),c.byref(children),c.byref(count)):
        ids=[children[i] for i in range(count.value)]
        if children: x.XFree(children)
        for child in ids: scan(child,depth+1)
scan(x.XDefaultRootWindow(d))
if len(sys.argv)==1: print(json.dumps(windows))
else:
    matches=[w for w,n in windows if n==sys.argv[1]]
    if len(matches)!=1: print(json.dumps(windows)); sys.exit(2)
    x.XSetInputFocus(d,matches[0],1,0)
    for key in sys.argv[2:]:
        code=x.XKeysymToKeycode(d,x.XStringToKeysym(key.encode())); assert code
        t.XTestFakeKeyEvent(d,code,True,0); t.XTestFakeKeyEvent(d,code,False,0)
    x.XFlush(d)
x.XCloseDisplay(d)
