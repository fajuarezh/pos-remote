import os
import zipfile

base_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
dist_dir = os.path.join(base_dir, "dist")
os.makedirs(dist_dir, exist_ok=True)
zip_path = os.path.join(dist_dir, "pos-remote-lambda.zip")

print("Empaquetando Lambda en:", zip_path)

include_dirs = ["src", "node_modules"]
include_files = ["package.json", "index.js"]
excluded_nm_segments = ("/.git", "/test", "/__pycache__", "/@supabase", "/supabase", "/.bin", "/eciesjs", "/@ecies", "/@noble")

with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED) as zipf:
    for f in include_files:
        full_f = os.path.join(base_dir, f)
        if os.path.exists(full_f):
            zipf.write(full_f, arcname=f)
            print(f"Agregado {f}")
    for d in include_dirs:
        full_d = os.path.join(base_dir, d)
        for root, dirs, files in os.walk(full_d):
            norm_root = root.replace("\\", "/")
            if any(seg in norm_root for seg in excluded_nm_segments):
                continue
            for file in files:
                if file.startswith(".env"):
                    continue
                if file.endswith((".md", ".map", ".txt", ".ts")) and "node_modules" in norm_root:
                    continue
                file_path = os.path.join(root, file)
                arcname = os.path.relpath(file_path, base_dir)
                zipf.write(file_path, arcname=arcname)

file_size_mb = os.path.getsize(zip_path) / (1024 * 1024)
print(f"Paquete generado exitosamente: {zip_path} ({file_size_mb:.2f} MB)")
