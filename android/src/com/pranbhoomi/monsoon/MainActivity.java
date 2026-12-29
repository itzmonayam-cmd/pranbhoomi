package com.pranbhoomi.monsoon;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.DisplayCutout;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.IOException;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.pranbhoomi.local";
    private static final String ENTRY_URL = "https://" + APP_HOST + "/index.html";

    private WebView webView;
    private float safeTopPx = 0f;
    private float safeRightPx = 0f;
    private float safeBottomPx = 0f;
    private float safeLeftPx = 0f;
    private long lastBackPressMs = 0L;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        window.getDecorView().setBackgroundColor(Color.parseColor("#0c0e14"));

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode =
                WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#0c0e14"));

        WebView.setWebContentsDebuggingEnabled(false);

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0c0e14"));
        webView.setLayerType(View.LAYER_TYPE_HARDWARE, null);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.setVerticalScrollBarEnabled(false);
        webView.setHorizontalScrollBarEnabled(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true);
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        final AssetManager assets = getAssets();

        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null || !APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    return super.shouldInterceptRequest(view, request);
                }

                String rawPath = uri.getPath();
                if (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath)) {
                    rawPath = "/index.html";
                }
                while (rawPath.startsWith("/")) {
                    rawPath = rawPath.substring(1);
                }
                if (rawPath.contains("..")) {
                    return buildNotFoundResponse();
                }

                String assetPath = "www/" + rawPath;
                try {
                    InputStream stream = assets.open(assetPath);
                    String mime = guessMimeType(rawPath);
                    String encoding = mime.startsWith("text/") || "application/json".equals(mime)
                        ? "UTF-8"
                        : null;
                    WebResourceResponse resp = new WebResourceResponse(mime, encoding, stream);
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Access-Control-Allow-Origin", "https://" + APP_HOST);
                    headers.put("Cache-Control", "max-age=3600");
                    resp.setResponseHeaders(headers);
                    resp.setStatusCodeAndReasonPhrase(200, "OK");
                    return resp;
                } catch (IOException e) {
                    return buildNotFoundResponse();
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                pushSafeInsetsToWebView(true);
            }
        });

        root.addView(
            webView,
            new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        );
        setContentView(root);

        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                float density = Math.max(1f, getResources().getDisplayMetrics().density);
                int left = 0;
                int right = 0;
                int top = 0;
                int bottom = 0;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                    DisplayCutout cutout = insets.getDisplayCutout();
                    if (cutout != null) {
                        left = cutout.getSafeInsetLeft();
                        right = cutout.getSafeInsetRight();
                        top = cutout.getSafeInsetTop();
                        bottom = cutout.getSafeInsetBottom();
                    }
                }

                float nextLeft = left / density;
                float nextRight = right / density;
                float nextTop = top / density;
                float nextBottom = bottom / density;
                boolean changed =
                    Math.abs(nextLeft - safeLeftPx) > 0.5f ||
                    Math.abs(nextRight - safeRightPx) > 0.5f ||
                    Math.abs(nextTop - safeTopPx) > 0.5f ||
                    Math.abs(nextBottom - safeBottomPx) > 0.5f;

                if (changed) {
                    safeLeftPx = nextLeft;
                    safeRightPx = nextRight;
                    safeTopPx = nextTop;
                    safeBottomPx = nextBottom;
                    pushSafeInsetsToWebView(false);
                }
                return insets;
            }
        });

        applyImmersiveFullscreen();
        webView.loadUrl(ENTRY_URL);
    }

    private void pushSafeInsetsToWebView(boolean force) {
        if (webView == null) return;
        if (!force && safeTopPx == 0f && safeRightPx == 0f && safeBottomPx == 0f && safeLeftPx == 0f) {
            return;
        }
        final String js = String.format(
            Locale.US,
            "(function(){var r=document.documentElement;if(!r)return;" +
            "r.style.setProperty('--android-safe-top','%.1fpx');" +
            "r.style.setProperty('--android-safe-right','%.1fpx');" +
            "r.style.setProperty('--android-safe-bottom','%.1fpx');" +
            "r.style.setProperty('--android-safe-left','%.1fpx');" +
            "window.dispatchEvent(new Event('pranbhoomi:safe-insets'));})();",
            safeTopPx,
            safeRightPx,
            safeBottomPx,
            safeLeftPx
        );
        webView.post(new Runnable() {
            @Override
            public void run() {
                if (webView != null) {
                    webView.evaluateJavascript(js, null);
                }
            }
        });
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveFullscreen() {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false);
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(
                    WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                );
            }
        } else {
            View decor = window.getDecorView();
            decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN
            );
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyImmersiveFullscreen();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersiveFullscreen();
        if (webView != null) {
            webView.onResume();
            webView.resumeTimers();
        }
    }

    @Override
    protected void onPause() {
        if (webView != null) {
            webView.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null) {
            // Dispatch Escape to close open modals/dialogue first; double-press within 1.5s exits app
            webView.evaluateJavascript(
                "window.dispatchEvent(new KeyboardEvent('keydown',{code:'Escape',key:'Escape'}));",
                null
            );
            long now = System.currentTimeMillis();
            if (now - lastBackPressMs < 1400L) {
                finish();
            } else {
                lastBackPressMs = now;
            }
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    private static WebResourceResponse buildNotFoundResponse() {
        WebResourceResponse resp = new WebResourceResponse("text/plain", "UTF-8", null);
        resp.setStatusCodeAndReasonPhrase(404, "Not Found");
        return resp;
    }

    private static String guessMimeType(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "text/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }
}
