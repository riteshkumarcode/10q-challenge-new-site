import html
style = "<style>body{font-family:Arial,sans-serif;font-size:12px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #444;padding:6px;text-align:left;vertical-align:top}th{background:#eee}</style>"
def table(rows, cols, meta=None):
    h = ["<html><head><meta charset='utf-8'>"+style+"</head><body><h2>Video import sheet</h2>"]
    if meta:
        for k,v in meta: h.append(f"<p>{k}: {html.escape(v)}</p>")
    h.append("<table><tr>"+"".join(f"<th>{c}</th>" for c in cols)+"</tr>")
    for r in rows: h.append("<tr>"+"".join(f"<td>{html.escape(str(x))}</td>" for x in r)+"</tr>")
    h.append("</table><p>Prepared for 10Q Challenge video import.</p></body></html>")
    return "\n".join(h)
topics=["Introduction to Motion","Distance and Displacement","Speed and Velocity","Acceleration","Equations of Motion","Graphical Representation","Relative Motion","Numerical Applications","Practice Problems","Chapter Revision"]
open("one-row.html","w",encoding="utf-8").write(table([["Introduction to Motion","Introduction to Motion","https://vimeo.com/1222056240?fl=ip&fe=ec"]],["Topic","Video Title","Vimeo URL"]))
rows=[]
for i,t in enumerate(topics):
    rows.append([i+1,t,f"{t} — Lecture {i+1}",f"https://vimeo.com/{1222056240+i}?fl=ip&fe=ec"])
rows[1][1]="distance  and   DISPLACEMENT"
rows[2][3]="https://player.vimeo.com/video/1222056242?h=abc123def0&badge=0"
rows[3][3]="vimeo.com/1222056243/0a1b2c3d4e"
open("ten-rows.html","w",encoding="utf-8").write(table(rows,["S. No.","Topic","Video Title","Vimeo URL"],[("Course","JEE Main 2027"),("Subject","Physics"),("Chapter","Motion in a Straight Line")]))
mixed=[[1,"Introduction to Motion","Intro again (duplicate id)","https://vimeo.com/1222056240"],
       [2,"Kinematics in Two Dimensions","Not a topic here","https://vimeo.com/1222056299"],
       [3,"Acceleration","Bad link","https://youtube.com/watch?v=abcdefghijk"],
       [4,"Speed and Velocity","Missing id","https://vimeo.com/channels/staffpicks"],
       [5,"Equations of Motion","A very long video title that will certainly wrap onto a second line inside its table cell in the PDF","https://vimeo.com/1222056277?fl=ip&fe=ec"]]
open("mixed.html","w",encoding="utf-8").write(table(mixed,["Sequence","Topic Name","Title","Link"]))
lines=["<html><head><meta charset='utf-8'>"+style+"</head><body><p>Chapter: Motion in a Straight Line</p>"]
for i,t in enumerate(topics[:3]):
    lines.append(f"<p>{i+1}. {t} – {t} part {i+1} – https://vimeo.com/{1222056300+i}</p>")
lines.append("</body></html>")
open("lines.html","w",encoding="utf-8").write("\n".join(lines))
import base64, zlib, struct
def png(w,h):
    raw=b"".join(b"\x00"+bytes([200,200,200]*w) for _ in range(h))
    def chunk(t,d): return struct.pack(">I",len(d))+t+d+struct.pack(">I",zlib.crc32(t+d)&0xffffffff)
    return b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",w,h,8,2,0,0,0))+chunk(b"IDAT",zlib.compress(raw))+chunk(b"IEND",b"")
open("scanned.html","w").write("<html><body style='margin:0'><img src='data:image/png;base64,"+base64.b64encode(png(400,300)).decode()+"'></body></html>")
# multi-page: 40 rows, header repeated on each page (thead)
h=["<html><head><meta charset='utf-8'>"+style+"</head><body><p>Chapter: Multi Page Chapter</p><table><thead><tr><th>#</th><th>Topic</th><th>Video Title</th><th>Vimeo URL</th></tr></thead><tbody>"]
for i in range(40):
    h.append(f"<tr><td>{i+1}</td><td>Bulk Topic {i+1:02d}</td><td>Bulk Video {i+1:02d}</td><td>https://vimeo.com/{1300000000+i}?fl=ip&amp;fe=ec</td></tr>")
h.append("</tbody></table></body></html>")
open("multi-page.html","w",encoding="utf-8").write("\n".join(h))
