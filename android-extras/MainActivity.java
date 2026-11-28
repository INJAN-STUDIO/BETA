package __PACKAGE__;

import android.Manifest;
import android.app.DownloadManager;
import android.content.Context;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.webkit.CookieManager;
import android.webkit.URLUtil;
import android.webkit.WebView;
import android.widget.Toast;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static final int REQ_STORAGE = 4242;
    private String[] pendingDownload;   // url, userAgent, contentDisposition, mimeType

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ShareTargetPlugin.class);
        super.onCreate(savedInstanceState);
        // The app's web view has no download handler of its own, so "Download" buttons did nothing.
        // This hands the file to Android's download manager (with the login cookie) -> saved in Downloads.
        try {
            WebView wv = getBridge().getWebView();
            wv.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) ->
                    startDownload(url, userAgent, contentDisposition, mimeType));
        } catch (Throwable t) {
            // never stop the app from opening because of this
        }
    }

    private void startDownload(String url, String ua, String cd, String mime) {
        if (Build.VERSION.SDK_INT <= 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED) {
            pendingDownload = new String[]{url, ua, cd, mime};
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
            return;
        }
        enqueue(url, ua, cd, mime);
    }

    private void enqueue(String url, String ua, String cd, String mime) {
        try {
            String name = URLUtil.guessFileName(url, cd, mime);
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(url));
            String cookie = CookieManager.getInstance().getCookie(url);
            if (cookie != null) r.addRequestHeader("Cookie", cookie);
            if (ua != null) r.addRequestHeader("User-Agent", ua);
            if (mime != null && !mime.isEmpty()) r.setMimeType(mime);
            r.setTitle(name);
            r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            r.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            dm.enqueue(r);
            Toast.makeText(this, "Downloading " + name + " (saved in Downloads)", Toast.LENGTH_LONG).show();
        } catch (Throwable t) {
            Toast.makeText(this, "Couldn't download that file", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != REQ_STORAGE) return;
        String[] p = pendingDownload;
        pendingDownload = null;
        if (p != null && grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            enqueue(p[0], p[1], p[2], p[3]);
        } else if (p != null) {
            Toast.makeText(this, "Allow storage access to save downloads", Toast.LENGTH_LONG).show();
        }
    }
}
