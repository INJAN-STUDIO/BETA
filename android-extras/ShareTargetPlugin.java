package __PACKAGE__;

import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.media.ExifInterface;
import android.graphics.Matrix;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Receives things shared to B.E.T.A. from other apps (screenshots, photos, text, PDFs).
 * The web app collects them with getPending() and attaches them to the message box.
 * Nothing is ever sent automatically.
 */
@CapacitorPlugin(name = "ShareTarget")
public class ShareTargetPlugin extends Plugin {

    private static final int MAX_ITEMS = 4;
    private static final int MAX_SIDE = 2048;
    private static final int MAX_IMG_BYTES = 3500 * 1024;
    private static final int MAX_FILE_BYTES = 3 * 1024 * 1024;

    private final ExecutorService pool = Executors.newSingleThreadExecutor();
    private final List<JSObject> pending = new ArrayList<>();

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) return;

        // Mark as handled so a rotation / re-delivery does not share it twice.
        final Intent copy = new Intent(intent);
        intent.setAction(Intent.ACTION_MAIN);

        pool.execute(() -> {
            try {
                JSObject item = readShare(copy);
                if (item == null) return;
                synchronized (pending) { pending.add(item); }
                new Handler(Looper.getMainLooper()).post(() ->
                        notifyListeners("shared", new JSObject(), true));
            } catch (Throwable t) {
                // never crash the app because of a share
            }
        });
    }

    @PluginMethod
    public void getPending(PluginCall call) {
        JSArray arr = new JSArray();
        synchronized (pending) {
            for (JSObject o : pending) arr.put(o);
            pending.clear();
        }
        JSObject ret = new JSObject();
        ret.put("items", arr);
        call.resolve(ret);
    }

    /** Opens Android's normal share sheet (WhatsApp, Bluetooth, copy, SMS ...) for a piece of text. */
    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text", "");
        String title = call.getString("title", "Share");
        if (text == null || text.isEmpty()) { call.reject("Nothing to share"); return; }
        try {
            Intent send = new Intent(Intent.ACTION_SEND);
            send.setType("text/plain");
            send.putExtra(Intent.EXTRA_TEXT, text);
            Intent chooser = Intent.createChooser(send, title);
            try {   // do not offer B.E.T.A. itself in its own share sheet
                chooser.putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS,
                        new ComponentName[]{new ComponentName(getContext(), getActivity().getClass())});
            } catch (Throwable ignored) { }
            getActivity().startActivity(chooser);
            call.resolve();
        } catch (Throwable t) {
            call.reject("Could not open the share sheet");
        }
    }

    // ---------------------------------------------------------------- reading

    private JSObject readShare(Intent intent) {
        JSObject out = new JSObject();
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        out.put("text", text == null ? "" : text);
        out.put("subject", subject == null ? "" : subject);

        List<Uri> uris = new ArrayList<>();
        try {
            if (Intent.ACTION_SEND.equals(intent.getAction())) {
                Uri u = getStreamUri(intent);
                if (u != null) uris.add(u);
            } else {
                ArrayList<Uri> many = Build.VERSION.SDK_INT >= 33
                        ? intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class)
                        : intent.<Uri>getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (many != null) uris.addAll(many);
            }
        } catch (Throwable ignored) { }
        if (uris.isEmpty()) {
            ClipData cd = intent.getClipData();
            if (cd != null) {
                for (int i = 0; i < cd.getItemCount(); i++) {
                    Uri u = cd.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            }
        }

        JSArray images = new JSArray();
        JSArray files = new JSArray();
        int skipped = 0, n = 0;
        ContentResolver cr = getContext().getContentResolver();
        for (Uri u : uris) {
            if (n >= MAX_ITEMS) { skipped++; continue; }
            try {
                String mime = cr.getType(u);
                if (mime == null) mime = intent.getType() == null ? "" : intent.getType();
                String name = displayName(cr, u);
                if (mime.startsWith("image/")) {
                    String b64 = shrinkImage(cr, u);
                    if (b64 == null) { skipped++; continue; }
                    JSObject o = new JSObject();
                    o.put("name", "shared-image-" + (n + 1) + ".jpg");
                    o.put("mime", "image/jpeg");
                    o.put("data", b64);
                    images.put(o);
                    n++;
                } else {
                    byte[] bytes = readLimited(cr, u, MAX_FILE_BYTES);
                    if (bytes == null) { skipped++; continue; }
                    JSObject o = new JSObject();
                    o.put("name", name == null ? "shared-file" : name);
                    o.put("mime", mime);
                    o.put("data", Base64.encodeToString(bytes, Base64.NO_WRAP));
                    files.put(o);
                    n++;
                }
            } catch (Throwable t) {
                skipped++;
            }
        }
        out.put("images", images);
        out.put("files", files);
        out.put("skipped", skipped);
        boolean empty = (text == null || text.isEmpty()) && images.length() == 0
                && files.length() == 0 && skipped == 0;
        return empty ? null : out;
    }

    private Uri getStreamUri(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) return intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
        return intent.getParcelableExtra(Intent.EXTRA_STREAM);
    }

    private String displayName(ContentResolver cr, Uri u) {
        try (Cursor c = cr.query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (Throwable ignored) { }
        return null;
    }

    private byte[] readLimited(ContentResolver cr, Uri u, int max) throws Exception {
        try (InputStream in = cr.openInputStream(u)) {
            if (in == null) return null;
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            int r, total = 0;
            while ((r = in.read(buf)) > 0) {
                total += r;
                if (total > max) return null;
                bos.write(buf, 0, r);
            }
            return bos.toByteArray();
        }
    }

    private String shrinkImage(ContentResolver cr, Uri u) throws Exception {
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        try (InputStream in = cr.openInputStream(u)) {
            if (in == null) return null;
            BitmapFactory.decodeStream(in, null, bounds);
        }
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null;
        int sample = 1;
        while (Math.max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= MAX_SIDE) sample *= 2;

        BitmapFactory.Options opt = new BitmapFactory.Options();
        opt.inSampleSize = sample;
        Bitmap bmp;
        try (InputStream in = cr.openInputStream(u)) {
            bmp = BitmapFactory.decodeStream(in, null, opt);
        }
        if (bmp == null) return null;

        int rot = 0;
        try (InputStream in = cr.openInputStream(u)) {
            if (in != null) {
                int o = new ExifInterface(in).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1);
                if (o == ExifInterface.ORIENTATION_ROTATE_90) rot = 90;
                else if (o == ExifInterface.ORIENTATION_ROTATE_180) rot = 180;
                else if (o == ExifInterface.ORIENTATION_ROTATE_270) rot = 270;
            }
        } catch (Throwable ignored) { }

        float scale = 1f;
        int big = Math.max(bmp.getWidth(), bmp.getHeight());
        if (big > MAX_SIDE) scale = (float) MAX_SIDE / big;
        if (rot != 0 || scale != 1f) {
            Matrix m = new Matrix();
            if (scale != 1f) m.postScale(scale, scale);
            if (rot != 0) m.postRotate(rot);
            Bitmap t = Bitmap.createBitmap(bmp, 0, 0, bmp.getWidth(), bmp.getHeight(), m, true);
            if (t != bmp) bmp.recycle();
            bmp = t;
        }

        // flatten transparency onto white (PNG screenshots) before JPEG
        Bitmap flat = Bitmap.createBitmap(bmp.getWidth(), bmp.getHeight(), Bitmap.Config.ARGB_8888);
        Canvas cv = new Canvas(flat);
        cv.drawColor(Color.WHITE);
        cv.drawBitmap(bmp, 0, 0, null);
        bmp.recycle();

        int q = 86;
        byte[] bytes;
        while (true) {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            flat.compress(Bitmap.CompressFormat.JPEG, q, bos);
            bytes = bos.toByteArray();
            if (bytes.length <= MAX_IMG_BYTES || q <= 50) break;
            q -= 10;
        }
        flat.recycle();
        if (bytes.length > MAX_IMG_BYTES) return null;
        return Base64.encodeToString(bytes, Base64.NO_WRAP);
    }
}
