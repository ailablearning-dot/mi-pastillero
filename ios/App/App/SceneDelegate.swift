import UIKit
import Capacitor

// Ciclo de vida por escenas (UIScene).
//
// Con el SDK de iOS 27 es OBLIGATORIO: una app compilada con Xcode 27 que no lo adopte no llega a
// abrirse en iOS 27 — UIKit la detiene en `UIApplicationMain` con "UIScene life cycle is required
// for apps built with this SDK". Así se descubrió el 2026-11-20, al instalar desde Xcode en un
// iPhone con iOS 27.2.1: la versión de la tienda seguía abriendo porque se enlazó con un SDK
// anterior, y el simulador de iOS 26.4 tampoco lo enseñaba.
//
// La ventana y el CAPBridgeViewController los sigue creando el storyboard `Main`, ahora declarado
// como `UISceneStoryboardFile` en el Info.plist: no hace falta montarlos a mano aquí.
//
// Lo único que cambia de sitio son los enlaces de entrada. Con escenas, iOS ya NO llama a
// `application(_:open:options:)` ni a `application(_:continue:...)` del AppDelegate: los entrega
// a la escena. Se reenvían a ApplicationDelegateProxy, que es por donde Capacitor y sus plugins
// (el login de Google/Apple, los deep links) los esperan. Y hay dos momentos: con la app ya
// abierta llegan por los métodos de abajo; si el enlace es lo que ARRANCA la app, vienen dentro
// de `connectionOptions` y hay que entregarlos al conectar la escena, o se pierden.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard scene is UIWindowScene else { return }
        if let url = connectionOptions.urlContexts.first?.url {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: url, options: [:])
        }
        if let actividad = connectionOptions.userActivities.first {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: actividad, restorationHandler: { _ in })
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for contexto in URLContexts {
            _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, open: contexto.url, options: [:])
        }
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        _ = ApplicationDelegateProxy.shared.application(UIApplication.shared, continue: userActivity, restorationHandler: { _ in })
    }
}
