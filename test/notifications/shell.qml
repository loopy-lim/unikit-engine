import QtQuick
import Quickshell
import Quickshell.Services.Notifications

ShellRoot {
    NotificationServer {
        actionsSupported: true
        bodySupported: true
        bodyMarkupSupported: true
        onNotification: notification => {
            notification.tracked = true
            const name = notification.summary
            const actions = notification.actions
            if (!['Keep', 'Open', 'Batch', 'Dismiss'].includes(name) || notification.appName !== 'Notices' ||
                notification.expireTimeout !== 10000 || !notification.transient || notification.resident ||
                notification.body !== 'A &lt;b&gt;한&lt;/b&gt; &amp; B' || actions.length !== 1 ||
                actions[0].identifier !== 'default' || notification.hints['suppress-sound'] !== true ||
                JSON.stringify(notification.hints).includes('noticePrivate7')) {
                console.log('NOTICE_MISMATCH')
                return
            }
            console.log('NOTICE_RECEIVED_' + name)
            notification.closed.connect(() => console.log('NOTICE_CLOSED_' + name))
            if (name === 'Open') Qt.callLater(() => actions[0].invoke())
            if (name === 'Dismiss') Qt.callLater(() => notification.dismiss())
        }
    }
}
